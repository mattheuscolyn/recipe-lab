import { describe, expect, it } from 'vitest'
import { canonicalIngredients, pilotRecipes } from '../data/pilotCatalog'
import { activePersonalRecipes, addPrivateIngredient, buildPersonalRecipeRevision, emptyPersonalRecipeLibrary, exportPersonalRecipeLibrary, importedRecipeToPersonalInput, importPersonalRecipeLibrary, inspectPersonalRecipeLibrary, loadPersonalRecipeLibrary, personalIngredientCatalog, PERSONAL_RECIPE_IMPORT_PENDING_KEY, PERSONAL_RECIPE_STORAGE_KEY, previewPersonalRecipeImport, removePersonalRecipe, savePersonalRecipeRevision, type PersonalRecipeInput } from './personalRecipesV3'
import { buildGenerateWeekPreviewRequest } from './generateWeekPreview'
import { generateWeekDraft } from './weekGeneratorV3'
import { planCookingBatch } from './planningV3'
import { buildBatchGroceryDemand } from './planningGroceryV3'
import { estimateBatchNutrition } from './batchNutrition'

const ingredient = canonicalIngredients[0]
const input = (revision = 1): PersonalRecipeInput => ({
  personalRecipeId: '90000000-0000-4000-8000-000000000001',
  revision,
  title: 'Our Weeknight Bowl',
  description: 'A private household dinner used for fresh meal planning.',
  sourceUrl: null,
  notes: '',
  storageNotes: '',
  emoji: '🥣',
  servings: 2,
  activeMinutes: 20,
  totalMinutes: 35,
  mealRoles: ['dinner'],
  ingredients: [{ ingredientId: ingredient.id, variantId: ingredient.variants[0].id, amount: 200, unit: ingredient.baseUnit, optional: false }],
  authorshipConfirmed: true,
  authorshipStatement: 'I wrote this recipe or have permission to use it privately.',
  freshUseReviewed: true,
  createdAt: '2026-11-22T18:00:00.000Z',
  updatedAt: `2026-11-22T18:0${revision}:00.000Z`,
})

describe('private personal recipe library', () => {
  it.each([
    { servings: 3, inferred: 4, min: 2, role: 'main', values: [468, 24, 49, 19, 3], totals: [1872, 96, 196, 76, 12], volume: null },
    { servings: 6, inferred: 6, min: 4, role: 'side', values: [334, 13, 10, 28, 3], totals: [2004, 78, 60, 168, 18], volume: null },
    { servings: 4, inferred: 8, min: 6, role: 'main', values: [210, 14, 39, 1, 16], totals: [1680, 112, 312, 8, 128], volume: 10 },
  ] as const)('keeps the publisher basis separate from $servings planning portions', ({ servings, inferred, min, role, values, totals, volume }) => {
    const [caloriesKcal, proteinG, carbohydrateG, fatG, fiberG] = values
    const base = { ...input(), sourceUrl: 'https://example.com/panel', reportedNutrition: { caloriesKcal, proteinG, carbohydrateG, fatG, fiberG } }
    const old = buildPersonalRecipeRevision(base, canonicalIngredients)
    const revised = buildPersonalRecipeRevision({ ...base, revision: 2, servings, inferredBatchBasis: {
      servings: inferred, confidence: volume === null ? 'household-estimate' : 'working-estimate',
      sourceYieldMin: min, sourceYieldMax: inferred, portionRole: role, batchVolumeCups: volume,
    } }, canonicalIngredients)
    expect(revised.output.sourceYield.range).toEqual({ min, max: inferred })
    expect(revised.output.planningGuidance.defaultMealPortions).toBe(servings)
    expect(revised.nutrition).toMatchObject({ status: 'publisher-reported', servingsInBasis: 1, caloriesKcal: { value: caloriesKcal } })
    expect(revised.requirements[0].selectedPlanningQuantity?.amount).toBe(old.requirements[0].selectedPlanningQuantity?.amount)
    expect(revised.mealRoles.primary).toEqual(role === 'side' ? ['side'] : ['dinner'])
    const full = estimateBatchNutrition(revised, 1, servings)!
    expect(full.originalBatch).toEqual(totals)
    expect(full.perPortion).toEqual(totals.map((value) => value / servings))
    const multiplier = 2 / servings
    const batch = planCookingBatch(revised, { batchId: 'batch-scaled', groceryDemandId: 'grocery-demand-scaled', multiplier })
    expect(batch.plannedOutput).toEqual({ kind: 'fixed-portion', amount: 2 })
    const demand = buildBatchGroceryDemand({ recipes: [revised], ingredients: canonicalIngredients, batches: [batch], scope: 'outstanding' })
    expect(demand.lines[0].knownSubtotal).toBeCloseTo(200 * multiplier)
    const scaled = estimateBatchNutrition(revised, multiplier, 2)!
    expect(scaled.scaledBatch[0]).toBeCloseTo(totals[0] * multiplier)
    expect(scaled.perPortion[0]).toBeCloseTo(totals[0] / servings)
  })
  it.each(pilotRecipes)('can prepare $title for explicit private review', (source) => {
    const imported = importedRecipeToPersonalInput(source, '2026-11-24T12:00:00.000Z')
    const recipe = buildPersonalRecipeRevision(imported, canonicalIngredients)
    expect(recipe.identity.recipeId).toBe(source.id)
    expect(recipe.source.canonicalUrl).toBe(source.source.url)
    expect(recipe.review.readiness.recommendationReady).toBe(true)
    expect(recipe.suitability.storageModes).toEqual([])
  })
  it('prefills an imported recipe for household review without inventing unresolved quantities or losing source text', () => {
    const source = pilotRecipes.find(({ requirements }) => requirements.some(({ quantity }) => quantity === null))!
    const imported = importedRecipeToPersonalInput(source, '2026-11-24T12:00:00.000Z')
    expect(imported.personalRecipeId).toBe(source.id)
    expect(imported.sourceUrl).toBe(source.source.url)
    expect(imported.servings).toBe(source.yield.planningServings.default)
    expect(imported.ingredients).toHaveLength(source.requirements.length)
    expect(imported.ingredients.find(({ amount }) => amount === null)?.originalText).toBeTruthy()
  })

  it('stores private ingredients with stable identities and keeps incompatible units explicit', () => {
    const created = addPrivateIngredient(window.localStorage, emptyPersonalRecipeLibrary(), { id: 'ingredient-private-asafoetida-1234', variantId: 'variant-private-asafoetida-1234', name: 'Asafoetida', unit: 'tsp' })
    try {
      const catalog = personalIngredientCatalog(created, canonicalIngredients)
      expect(catalog.at(-1)).toMatchObject({ displayName: 'Asafoetida', baseUnit: 'tsp' })
      const recipe = buildPersonalRecipeRevision({ ...input(), ingredients: [{ ingredientId: 'ingredient-private-asafoetida-1234', variantId: 'variant-private-asafoetida-1234', amount: null, unit: 'item', optional: false, originalText: 'Asafoetida, amount not specified' }] }, catalog)
      expect(recipe.requirements[0]).toMatchObject({ selectedPlanningQuantity: null, nonQuantified: 'as-needed' })
      const ingredient = { ...input().ingredients[0], ingredientId: 'ingredient-private-asafoetida-1234', variantId: 'variant-private-asafoetida-1234', unit: 'tsp' as const, amount: 3 }
      const mixed = buildPersonalRecipeRevision({ ...input(), ingredients: [ingredient, { ...ingredient, unit: 'tbsp', amount: 1 }, { ...ingredient, unit: 'g', amount: 5 }] }, catalog)
      const batch = planCookingBatch(mixed, { batchId: 'batch-private-spice', groceryDemandId: 'grocery-demand-private-spice', multiplier: 1 })
      const demand = buildBatchGroceryDemand({ recipes: [mixed], ingredients: catalog, batches: [batch], scope: 'outstanding' })
      expect(demand.lines).toHaveLength(1)
      expect(demand.lines[0]).toMatchObject({ unit: 'tsp', knownSubtotal: 6, total: null, unresolved: true })
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

  it('creates a recommendation-ready fresh-only v3 revision without inventing storage guidance', () => {
    const recipe = buildPersonalRecipeRevision(input(), canonicalIngredients)
    expect(recipe.review.readiness.recommendationReady).toBe(true)
    expect(recipe.review.readiness.cookingModeReady).toBe(false)
    expect(recipe.source.evidence[0]).toMatchObject({ kind: 'user-entered', sourceUrl: null })
    expect(recipe.source.rights.factualMetadataUse).toBe('private-household')
    expect(recipe.suitability).toMatchObject({ reviewState: 'unknown', storageModes: [] })
    expect(recipe.suitability.leftoverQuality.value).toBeNull()
  })

  it('preserves optional provenance and household notes without approving stored service', () => {
    const recipe = buildPersonalRecipeRevision({ ...input(), sourceUrl: 'https://example.com/our-recipe', notes: 'Use the smaller pan.', storageNotes: 'We usually refrigerate and reheat this.' }, canonicalIngredients)
    expect(recipe.source.evidence[0]).toMatchObject({ sourceUrl: 'https://example.com/our-recipe', reviewerNote: expect.stringContaining('Use the smaller pan') })
    expect(recipe.suitability.notes).toContain('Household storage/reheating note (not safety-approved): We usually refrigerate and reheat this.')
    expect(recipe.suitability.storageModes).toEqual([])
    expect(recipe.review.safetyReviewed).toBe(false)
  })

  it('persists immutable revisions locally and keeps prior versions', () => {
    const first = savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), input(1), canonicalIngredients)
    const second = savePersonalRecipeRevision(window.localStorage, first, { ...input(2), title: 'Our Weeknight Bowl v2' }, canonicalIngredients)
    expect(second.recipes[0].revisions).toHaveLength(2)
    expect(activePersonalRecipes(second)[0].identity.title).toBe('Our Weeknight Bowl v2')
    expect(second.recipes[0].revisions[0].recipe.identity.title).toBe('Our Weeknight Bowl')
    expect(loadPersonalRecipeLibrary(window.localStorage)).toEqual(second)
    expect(() => savePersonalRecipeRevision(window.localStorage, second, input(2), canonicalIngredients)).toThrow(/immutable/)
    window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
  })

  it('loads existing v1 personal recipes with empty optional fields', () => {
    const recipe = buildPersonalRecipeRevision(input(), canonicalIngredients)
    const legacyInput = structuredClone(input()) as Record<string, unknown>
    delete legacyInput.sourceUrl
    delete legacyInput.notes
    delete legacyInput.storageNotes
    window.localStorage.setItem(PERSONAL_RECIPE_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, recipes: [{ personalRecipeId: input().personalRecipeId, activeRevisionId: recipe.identity.revisionId, revisions: [{ input: legacyInput, recipe }] }] }))
    try {
      const loaded = inspectPersonalRecipeLibrary(window.localStorage)
      expect(loaded.error).toBeNull()
      expect(loaded.library?.recipes[0].revisions[0].input).toMatchObject({ sourceUrl: null, notes: '', storageNotes: '' })
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

  it('never overwrites unreadable private recipe data with an empty library', () => {
    const broken = '{"schemaVersion":1,"recipes":['
    window.localStorage.setItem(PERSONAL_RECIPE_STORAGE_KEY, broken)
    try {
      const fallback = loadPersonalRecipeLibrary(window.localStorage)
      expect(fallback).toEqual(emptyPersonalRecipeLibrary())
      expect(inspectPersonalRecipeLibrary(window.localStorage)).toEqual({ library: null, rawRecovery: broken, error: expect.stringContaining('not replaced with an empty library') })
      expect(() => savePersonalRecipeRevision(window.localStorage, fallback, input(), canonicalIngredients)).toThrow(/unreadable/)
      expect(window.localStorage.getItem(PERSONAL_RECIPE_STORAGE_KEY)).toBe(broken)
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

  it('exports and safely merges immutable histories without losing either side', () => {
    window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
    try {
      const current = savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), input(1), canonicalIngredients)
      const importedBase = emptyPersonalRecipeLibrary()
      const otherInput = { ...input(1), personalRecipeId: '90000000-0000-4000-8000-000000000002', title: 'Imported Breakfast', mealRoles: ['breakfast' as const] }
      const otherRecipe = buildPersonalRecipeRevision(otherInput, canonicalIngredients)
      const incoming = { ...importedBase, recipes: [{ personalRecipeId: otherInput.personalRecipeId, activeRevisionId: otherRecipe.identity.revisionId, revisions: [{ input: otherInput, recipe: otherRecipe }] }] }
      const raw = exportPersonalRecipeLibrary(incoming)
      const preview = previewPersonalRecipeImport(current, raw)
      expect(preview).toMatchObject({ addedRecipes: 1, addedRevisions: 1, conflicts: [] })
      const merged = importPersonalRecipeLibrary(window.localStorage, current, raw)
      expect(merged.recipes.map(({ personalRecipeId }) => personalRecipeId)).toEqual([input().personalRecipeId, otherInput.personalRecipeId])
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

  it('blocks conflicting immutable revisions and requires an explicit active-revision choice', () => {
    window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
    try {
      const first = savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), input(1), canonicalIngredients)
      const second = savePersonalRecipeRevision(window.localStorage, first, input(2), canonicalIngredients)
      const collision = structuredClone(first)
      collision.recipes[0].revisions[0].input.title = 'Mutated immutable content'
      expect(previewPersonalRecipeImport(second, JSON.stringify(collision)).conflicts.map(({ code }) => code)).toContain('revision-collision')
      expect(previewPersonalRecipeImport(first, exportPersonalRecipeLibrary(second)).conflicts.map(({ code }) => code)).toContain('active-revision-choice')
      const selected = previewPersonalRecipeImport(first, exportPersonalRecipeLibrary(second), { [input().personalRecipeId]: second.recipes[0].activeRevisionId })
      expect(selected.merged?.recipes[0]).toMatchObject({ activeRevisionId: second.recipes[0].activeRevisionId, revisions: expect.arrayContaining(second.recipes[0].revisions) })
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

  it('deletes only after an explicit domain call and protects against a stale tab', () => {
    window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
    try {
      const current = savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), input(1), canonicalIngredients)
      const newer = savePersonalRecipeRevision(window.localStorage, current, input(2), canonicalIngredients)
      expect(() => removePersonalRecipe(window.localStorage, current, input().personalRecipeId)).toThrow(/another tab/)
      expect(removePersonalRecipe(window.localStorage, newer, input().personalRecipeId).recipes).toEqual([])
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

  it('surfaces an interrupted import without treating it as authoritative', () => {
    window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
    window.localStorage.removeItem(PERSONAL_RECIPE_IMPORT_PENDING_KEY)
    try {
      const current = savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), input(1), canonicalIngredients)
      const pending = { ...current, recipes: [] }
      window.localStorage.setItem(PERSONAL_RECIPE_IMPORT_PENDING_KEY, JSON.stringify(pending))
      const result = inspectPersonalRecipeLibrary(window.localStorage)
      expect(result.library).toEqual(current)
      expect(result.error).toMatch(/interrupted/)
      expect(result.rawRecovery).toContain('interruptedImport')
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY); window.localStorage.removeItem(PERSONAL_RECIPE_IMPORT_PENDING_KEY) }
  })

  it('protects an interrupted import journal from create, edit, and delete attempts', () => {
    window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
    window.localStorage.removeItem(PERSONAL_RECIPE_IMPORT_PENDING_KEY)
    try {
      const current = savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), input(1), canonicalIngredients)
      const authoritative = window.localStorage.getItem(PERSONAL_RECIPE_STORAGE_KEY)
      const interrupted = JSON.stringify({ ...current, recipes: [] })
      window.localStorage.setItem(PERSONAL_RECIPE_IMPORT_PENDING_KEY, interrupted)
      expect(() => savePersonalRecipeRevision(window.localStorage, current, input(2), canonicalIngredients)).toThrow(/interrupted.*recovery/)
      expect(() => removePersonalRecipe(window.localStorage, current, input().personalRecipeId)).toThrow(/interrupted.*recovery/)
      expect(window.localStorage.getItem(PERSONAL_RECIPE_STORAGE_KEY)).toBe(authoritative)
      expect(window.localStorage.getItem(PERSONAL_RECIPE_IMPORT_PENDING_KEY)).toBe(interrupted)
      expect(inspectPersonalRecipeLibrary(window.localStorage).rawRecovery).toContain('interruptedImport')
    } finally {
      window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
      window.localStorage.removeItem(PERSONAL_RECIPE_IMPORT_PENDING_KEY)
    }
  })

  it('protects newer private recipe changes against stale editor saves', () => {
    window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY)
    try {
      const original = savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), input(1), canonicalIngredients)
      const updated = savePersonalRecipeRevision(window.localStorage, original, { ...input(2), title: 'Edited in another tab' }, canonicalIngredients)
      const savedRaw = window.localStorage.getItem(PERSONAL_RECIPE_STORAGE_KEY)
      expect(() => savePersonalRecipeRevision(window.localStorage, original, { ...input(3), title: 'Stale edit' }, canonicalIngredients)).toThrow(/changed since this view loaded/)
      expect(window.localStorage.getItem(PERSONAL_RECIPE_STORAGE_KEY)).toBe(savedRaw)
      expect(loadPersonalRecipeLibrary(window.localStorage)).toEqual(updated)
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

  it('rejects unknown ingredient variants and unsupported claims', () => {
    expect(() => buildPersonalRecipeRevision({ ...input(), ingredients: [{ ...input().ingredients[0], variantId: 'variant-not-real' }] }, canonicalIngredients)).toThrow(/not in the local catalog/)
    expect(() => buildPersonalRecipeRevision({ ...input(), authorshipConfirmed: false } as unknown as PersonalRecipeInput, canonicalIngredients)).toThrow()
  })

  it('uses an eligible private recipe in the real engine without authorizing stored meals', () => {
    const recipe = buildPersonalRecipeRevision(input(), canonicalIngredients)
    const request = buildGenerateWeekPreviewRequest({
      weekStart: '2027-06-07', timeZone: 'America/Los_Angeles', mode: 'real', includedMeals: { breakfast: false, lunch: false, dinner: true }, portions: { breakfast: 2, lunch: 2, dinner: 2 }, sundayPrep: false, maxDinnerActiveMinutes: 45, officeLunches: true, avoidedRecipeIds: [], preferredRecipeIds: [], personalRecipes: [recipe],
    })
    const draft = generateWeekDraft({ request, ingredients: canonicalIngredients, options: { maxCompleteSolutions: 1, maxSearchNodes: 500, maxOptionsPerRequirement: 2, maxRoutes: 100 } })
    expect(draft.status).toBe('complete')
    expect(draft.meals.filter(({ status }) => status === 'planned')).toHaveLength(7)
    expect(draft.selectedRoutes.every(({ pattern }) => pattern === 'fresh')).toBe(true)
    expect(draft.selectedRoutes.every(({ recipeId }) => recipeId === recipe.identity.recipeId)).toBe(true)
  }, 20_000)
})
