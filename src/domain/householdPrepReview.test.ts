import { describe, expect, it } from 'vitest'
import { libraryIngredients, libraryRecipes } from '../data/recipeLibrary'
import { buildPersonalRecipeRevision, emptyPersonalRecipeLibrary, importedRecipeToPersonalInput } from './personalRecipesV3'
import { applyHouseholdPrepReviews, prepReviewSchema, recipeContainsRice, resolvePrepReviews, type PrepReview } from './householdPrepReview'
import { buildGenerateWeekPreviewRequest, type GenerateWeekPreviewConfiguration } from './generateWeekPreview'
import { generateWeekDraft } from './weekGeneratorV3'
import { createBasketPricer } from './basketPricing'
import { commitAcceptedWeekPlan, loadAcceptedWeekPlan, reviewWeekDraftAcceptance } from './weekDraftAcceptanceV3'
import { personalDataV3Schema } from './personalDataV3'
import { convertQuantity } from './units'

const now = '2026-11-29T18:00:00.000Z'
const titles = ['Three Sisters soup (corn, bean and squash)', 'Chickpea and vegetable curry', 'Whitefish tacos', 'Turkey stir-fry', 'Chicken Tikka', '20-Minute Beef Stroganoff', 'Adult Macaroni and Cheese', 'Za’atar chicken sheet pan dinner']
const base = titles.map((title) => buildPersonalRecipeRevision(importedRecipeToPersonalInput(libraryRecipes.find((recipe) => recipe.title === title)!, now), libraryIngredients))
// These household reviews are explicitly test-only. Their ingredient facts come from the public library.
const review = (index: number, partial: Partial<PrepReview> = {}): PrepReview => ({
  recipeId: base[index].identity.recipeId, revisionId: base[index].identity.revisionId, reviewedAt: now,
  prep: true, quality: 'good', fridgeHours: 96, freezer: false, rice: false, lowOdor: true,
  lunch: true, assembly: 'none', reheat: 'suitable', activeMinutes: 3, elapsedMinutes: 8,
  instructions: 'Test household assessment: portion promptly and keep cold before reheating.', ...partial,
})
const options = { maxSearchNodes: 18_000, maxOptionsPerRequirement: 10, maxCompleteSolutions: 8, maxRoutes: 1_200, maxPrepWindowsPerRoute: 1, maxStoredMealsPerBatch: 4 }
const priceIngredient = libraryIngredients.find(({ id }) => id === 'ingredient-olive-oil')!
const oliveOil = { ingredientId: priceIngredient.id, variantId: priceIngredient.variants[0].id, amount: 500, unit: 'ml' as const, dollars: 9, perishable: false }
const config: GenerateWeekPreviewConfiguration = {
  weekStart: '2026-11-30', timeZone: 'America/Los_Angeles', mode: 'real',
  includedMeals: { breakfast: false, lunch: true, dinner: true }, lunchDays: [0, 1, 2, 3, 4],
  portions: { breakfast: 2, lunch: 2, dinner: 2 }, sundayPrep: true, maxDinnerActiveMinutes: 45,
  officeLunches: true, avoidedRecipeIds: [], preferredRecipeIds: [], costPriority: 'balanced',
  ratings: { [base[4].identity.recipeId]: 1, [base[5].identity.recipeId]: 5 },
  recentMeals: [{ recipeId: base[6].identity.recipeId, servedAt: now }],
  prices: [oliveOil],
  pantry: [{ availabilityId: 'availability-test-olive-oil', canonicalIngredientId: oliveOil.ingredientId, variantId: oliveOil.variantId, confidence: 'confirmed-measured', quantity: { amount: 50, unit: 'ml' } }],
  overrides: Object.fromEntries(Array.from({ length: 7 }, (_, index) => [
    index === 0 ? '2026-11-30-dinner' : `2026-12-0${index}-dinner`,
    { avoidRecipeIds: [base[0].identity.recipeId, ...(index === 3 ? [] : [base[1].identity.recipeId])], ...(index === 3 ? { lockedRecipeId: base[1].identity.recipeId } : {}) },
  ])),
}

describe('household prep and office lunches', () => {
  it('ties a private review to the exact ingredient revision and enforces storage ceilings', () => {
    const first = applyHouseholdPrepReviews(base, [review(0)])
    expect(first.recipes[0].identity.revisionId).not.toBe(base[0].identity.revisionId)
    expect(first.assessments[0]).toMatchObject({ recipeRevisionId: first.recipes[0].identity.revisionId })
    expect(base[0].suitability.storageModes).toEqual([])
    expect(applyHouseholdPrepReviews(base, [review(0, { revisionId: 'revision-stale' })]).assessments).toEqual([])
    expect(prepReviewSchema.safeParse(review(0, { fridgeHours: 120 })).success).toBe(false)
    expect(prepReviewSchema.safeParse(review(0, { rice: true, fridgeHours: 48 })).success).toBe(false)
    expect(prepReviewSchema.safeParse(review(0, { freezer: true, reheat: 'not-needed' })).success).toBe(false)
    const riceSoup = buildPersonalRecipeRevision(importedRecipeToPersonalInput(libraryRecipes.find(({ title }) => title === 'Bean and Green Chili Soup')!, now), libraryIngredients)
    expect(applyHouseholdPrepReviews([riceSoup], [review(0, { recipeId: riceSoup.identity.recipeId, revisionId: riceSoup.identity.revisionId })]).assessments).toEqual([])
  })

  it('generates seven dinners and five packed lunches with Sunday cook, mixed storage, and dinner leftovers', () => {
    const overlay = applyHouseholdPrepReviews(base, [review(0, { fridgeHours: 72, freezer: true }), review(1, { prep: false, fridgeHours: 24 })])
    const request = buildGenerateWeekPreviewRequest({ ...config, personalRecipes: overlay.recipes, personalAssessments: overlay.assessments })
    const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options })
    expect(draft).toMatchObject({ status: 'complete', unmetRequirements: [] })
    const lunches = draft.meals.filter(({ meal, status }) => meal === 'lunch' && status === 'planned')
    expect(lunches).toHaveLength(5)
    expect(lunches.every((meal) => meal.requestedPortions === 2 && meal.service !== 'fresh')).toBe(true)
    expect(draft.score.distinctDinners).toBeGreaterThanOrEqual(4)
    expect(draft.selectedRoutes.some(({ cookingWindowId, pattern }) => pattern === 'dedicated-prep' && cookingWindowId === 'cooking-window-sunday-prep')).toBe(true)
    expect(draft.selectedRoutes.some(({ pattern }) => pattern === 'prior-meal-leftovers')).toBe(true)
    expect(lunches.some(({ service }) => service === 'frozen-leftover')).toBe(true)
    expect(lunches.some(({ service }) => service === 'refrigerated-leftover')).toBe(true)
    expect(new Set(draft.groceryDemand.lines.flatMap((line) => line.contributions.map(({ batchId }) => batchId))).size).toBe(draft.batches.length)
    expect(draft.groceryDemand.lines.some((line) => line.pantry.applied > 0)).toBe(true)
    expect(createBasketPricer(libraryIngredients, request.prices!)(draft.groceryDemand).unpriced).toBeGreaterThan(3)
  }, 30_000)

  it('leaves office lunches open without matching service evidence', () => {
    const request = buildGenerateWeekPreviewRequest({ ...config, personalRecipes: base })
    const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options: { ...options, maxSearchNodes: 200 } })
    expect(draft.status).toBe('incomplete')
    expect(draft.meals.filter(({ meal, status }) => meal === 'lunch' && status === 'planned')).toHaveLength(0)
    expect(draft.unmetRequirements.filter(({ mealRequirementId }) => mealRequirementId.endsWith('-lunch')).every(({ blockers }) =>
      blockers.some(({ code }) => code === 'no-reviewed-stored-lunch'))).toBe(true)
  })

  it('carries an existing review through nutrition-only revisions but not changes to ingredients', () => {
    const original = importedRecipeToPersonalInput(libraryRecipes.find(({ title }) => title === titles[0])!, now)
    const previous = buildPersonalRecipeRevision(original, libraryIngredients)
    const current = { ...original, revision: 2, reportedNutrition: { caloriesKcal: 200 } }
    const revised = buildPersonalRecipeRevision(current, libraryIngredients)
    const stored = { ...review(0), recipeId: original.personalRecipeId, revisionId: previous.identity.revisionId }
    const revisions = [{ input: original, recipe: previous }, { input: current, recipe: revised }]
    const record = { personalRecipeId: original.personalRecipeId, activeRevisionId: revised.identity.revisionId, recommendationEnabled: true, revisions }
    const library = { ...emptyPersonalRecipeLibrary(), recipes: [record] }
    expect(resolvePrepReviews(library, [stored])).toEqual([{ ...stored, revisionId: revised.identity.revisionId }])
    const changed = { ...current, ingredients: current.ingredients.slice(1), revision: 3 }
    const changedRecipe = buildPersonalRecipeRevision(changed, libraryIngredients)
    expect(resolvePrepReviews({ ...library, recipes: [{ ...record, activeRevisionId: changedRecipe.identity.revisionId, revisions: [...revisions, { input: changed, recipe: changedRecipe }] }] }, [stored])).toEqual([])
  })

  it('fills Dec 2–5 with a feasible prep window despite a one-node ranking limit and reconciles saved demand', () => {
    const overlay = applyHouseholdPrepReviews(base, [
      review(0, { fridgeHours: 48 }), review(1, { prep: false, fridgeHours: 36 }),
      review(2, { assembly: 'intensive' }), review(3, { rice: true, fridgeHours: 24 }),
    ])
    const fixed = {
      ...config, portions: { breakfast: 2, lunch: 1, dinner: 2 },
      lunchDays: [2, 3, 4, 5], dinnerDays: [2, 3, 4, 5], overrides: {},
      allowOfficeAssembly: true, earliestCookingStart: '2026-12-01T23:00:00.000Z',
      pantry: config.pantry?.map((lot) => ({ ...lot, quantity: { amount: 1, unit: 'ml' as const } })),
      initialPrepWindow: { date: '2026-12-01', start: '17:00', end: '19:00' },
      personalRecipes: overlay.recipes, personalAssessments: overlay.assessments,
    } satisfies GenerateWeekPreviewConfiguration
    const request = buildGenerateWeekPreviewRequest(fixed)
    const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options: { ...options, maxSearchNodes: 1 } })
    const meals = draft.meals.filter(({ status }) => status === 'planned')
    expect(draft.status).toBe('complete')
    expect(meals).toHaveLength(8)
    expect(meals.reduce((sum, meal) => sum + meal.requestedPortions, 0)).toBe(12)
    const lunches = meals.filter(({ meal }) => meal === 'lunch')
    expect(lunches.every(({ recipeId, service }) => [base[0].identity.recipeId, base[1].identity.recipeId].includes(recipeId!) && service === 'refrigerated-leftover')).toBe(true)
    expect(draft.selectedRoutes.some(({ pattern }) => pattern === 'prior-meal-leftovers')).toBe(true)
    expect(draft.selectedRoutes.every(({ cookingStartsAt, activeMinutes }) => cookingStartsAt! >= fixed.earliestCookingStart && activeMinutes <= 45)).toBe(true)
    for (const batch of draft.batches) {
      const allocations = draft.allocations.filter(({ source }) => source.kind === 'planned-batch' && source.batchId === batch.batchId)
      expect(allocations.length).toBeGreaterThan(0)
      expect(allocations.reduce((total, allocation) => total + allocation.amount.amount, 0)).toBeLessThanOrEqual(batch.plannedOutput.amount + 1e-9)
    }
    const oil = draft.groceryDemand.lines.find(({ canonicalIngredientId, variantId }) => canonicalIngredientId === oliveOil.ingredientId && variantId === oliveOil.variantId)!
    const expected = draft.batches.reduce((total, batch) => {
      const recipe = request.recipeSnapshot.find(({ identity }) => identity.revisionId === batch.recipeRevisionId)!
      return total + recipe.requirements.filter(({ canonicalIngredientId, variantId, optional }) =>
        canonicalIngredientId === oil.canonicalIngredientId && variantId === oil.variantId && !optional)
        .reduce((sum, { selectedPlanningQuantity }) => selectedPlanningQuantity?.amount != null
          ? sum + convertQuantity({ amount: selectedPlanningQuantity.amount, unit: selectedPlanningQuantity.unit }, oil.unit).amount * batch.multiplier : sum, 0)
    }, 0)
    expect(oil.total).toBeCloseTo(expected)
    const expectedNet = Math.max(0, expected - convertQuantity({ amount: 1, unit: 'ml' }, oil.unit).amount)
    expect(oil.pantry.toBuy).toBeCloseTo(expectedNet)
    const price = createBasketPricer(libraryIngredients, [oliveOil])(draft.groceryDemand)
    expect(expectedNet).toBeGreaterThan(0)
    expect(price.packages.get(`${oil.canonicalIngredientId}:${oil.variantId}`)?.packages).toBe(Math.ceil(convertQuantity({ amount: expectedNet, unit: oil.unit }, 'ml').amount / 500))

    const storage = new Map<string, string>()
    const isolated = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) }, removeItem: (key: string) => { storage.delete(key) } }
    const current = personalDataV3Schema.parse({ schemaVersion: 3, preferences: {}, plan: [], checkedGroceries: {}, pantry: [], mealRequirements: [], cookEvents: [], batches: [], allocations: [], preparedFoodLots: [], tasks: [], legacyRecipeChoices: [], migrationRecovery: null })
    const reviewed = reviewWeekDraftAcceptance({ mode: 'real', request, draft, current, acceptedAt: fixed.earliestCookingStart })
    expect(reviewed.candidate, JSON.stringify(reviewed.blockers)).toBeTruthy()
    expect(commitAcceptedWeekPlan(isolated, reviewed.candidate!, { expectedFingerprint: null, activationEnabled: true }).persisted).toBe(true)
    expect(loadAcceptedWeekPlan(isolated).envelope?.current.groceryProvenance.demand).toEqual(draft.groceryDemand)

    const late = buildGenerateWeekPreviewRequest({ ...fixed, initialPrepWindow: { date: '2026-12-02', start: '14:00', end: '15:00' } })
    const partial = generateWeekDraft({ request: late, ingredients: libraryIngredients, options: { ...options, maxSearchNodes: 250 } })
    expect(partial.meals.find(({ date, meal }) => date === '2026-12-02' && meal === 'lunch')?.status).toBe('unmet')
    expect(partial.unmetRequirements.find(({ mealRequirementId }) => mealRequirementId === 'meal-requirement-2026-12-02-lunch')?.blockers)
      .toContainEqual(expect.objectContaining({ code: 'no-reviewed-lunch-fits-window' }))
  }, 30_000)
})

it('uses a fitting weekday prep window when Sunday is outside the reviewed fridge limit', () => {
  const overlay = applyHouseholdPrepReviews(base.slice(0, 1), [review(0, { basis: 'editorial', fridgeHours: 24 })])
  const request = buildGenerateWeekPreviewRequest({
    ...config, includedMeals: { breakfast: false, lunch: true, dinner: false },
    portions: { breakfast: 2, lunch: 1, dinner: 2 }, lunchDays: [3], overrides: {},
    personalRecipes: overlay.recipes, personalAssessments: overlay.assessments,
  })
  const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options })
  expect(draft.status).toBe('complete')
  expect(draft.selectedRoutes[0].cookingWindowId).not.toBe('cooking-window-sunday-prep')
  expect(draft.meals.find(({ status }) => status === 'planned')?.service).toBe('refrigerated-leftover')
  expect(overlay.recipes[0].source.evidence.at(-2)).toMatchObject({ kind: 'editorial-judgment' })
})

it('requires a cited selection for a ranged yield and uses it to size the batch', () => {
  const recipe = structuredClone(base[0])
  const sourceYield = recipe.output.sourceYield
  const evidenceIds = sourceYield.evidenceIds
  recipe.output.sourceYield = { ...sourceYield, amount: null, range: { min: 4, max: 6 } }
  const request = buildGenerateWeekPreviewRequest({
    ...config, includedMeals: { breakfast: false, lunch: false, dinner: true },
    dinnerDays: [2], personalRecipes: [recipe], overrides: {},
  })
  expect(generateWeekDraft({ request, ingredients: libraryIngredients, options }).status).toBe('incomplete')
  recipe.output.planningGuidance.reviewedSourceYield = { amount: 4, evidenceIds, confidence: 'reviewed' }
  recipe.output.scaling.allowedMultipliers = [0.5, 1, 2]
  for (const requirement of recipe.requirements) requirement.scaling = 'linear'
  const reviewedRequest = buildGenerateWeekPreviewRequest({
    ...config, includedMeals: { breakfast: false, lunch: false, dinner: true },
    dinnerDays: [2], personalRecipes: [recipe], overrides: {},
  })
  const draft = generateWeekDraft({ request: reviewedRequest, ingredients: libraryIngredients, options })
  expect(draft).toMatchObject({ status: 'complete', batches: [{ multiplier: 0.5, plannedOutput: { amount: 2 } }] })
  recipe.output.planningGuidance.reviewedSourceYield.amount = 3
  expect(() => buildGenerateWeekPreviewRequest({
    ...config, personalRecipes: [recipe], overrides: {},
  })).toThrow(/inside the source range/)
})

it('never offers past Sunday prep when starting a current-week draft on Tuesday', () => {
  const overlay = applyHouseholdPrepReviews(base.slice(0, 1), [review(0, { fridgeHours: 72 })])
  const earliestCookingStart = '2026-12-01T21:00:00.000Z'
  const request = buildGenerateWeekPreviewRequest({
    ...config, earliestCookingStart, includedMeals: { breakfast: false, lunch: true, dinner: false },
    portions: { breakfast: 2, lunch: 1, dinner: 2 }, lunchDays: [2], overrides: {},
    personalRecipes: overlay.recipes, personalAssessments: overlay.assessments,
  })
  expect(request.cookingWindows.every(({ start }) => start >= earliestCookingStart)).toBe(true)
  const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options })
  expect(draft.status).toBe('complete')
  expect(draft.selectedRoutes[0].cookingStartsAt! >= earliestCookingStart).toBe(true)
})

it('plans Dec 2–5 around an explicit evening prep window and shares batches without monotonous lunches', () => {
  const overlay = applyHouseholdPrepReviews(base, [review(0, { fridgeHours: 72 }), review(1, { fridgeHours: 72 }), review(3, { fridgeHours: 72 })])
  const request = buildGenerateWeekPreviewRequest({
    ...config, ratings: {}, recentMeals: [], prices: [], pantry: [], overrides: {},
    lunchDays: [2, 3, 4, 5], dinnerDays: [2, 3, 4, 5], portions: { breakfast: 2, lunch: 1, dinner: 2 },
    earliestCookingStart: '2026-12-01T22:00:00.000Z',
    initialPrepWindow: { date: '2026-12-01', start: '17:00', end: '18:00' },
    personalRecipes: overlay.recipes, personalAssessments: overlay.assessments,
  })
  expect(request.cookingWindows.some(({ cookingWindowId }) => cookingWindowId.endsWith('-breakfast'))).toBe(false)
  const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options: { ...options, maxCompleteSolutions: 48 } })
  const meals = draft.meals.filter(({ status }) => status === 'planned')
  const lunches = meals.filter(({ meal }) => meal === 'lunch')
  expect(draft.status).toBe('complete')
  expect(meals.reduce((sum, { requestedPortions }) => sum + requestedPortions, 0)).toBe(12)
  expect(draft.selectedRoutes.find(({ routeId }) => routeId === lunches[0].routeId)?.cookingWindowId).toBe('cooking-window-initial-prep')
  expect(lunches.every((lunch) => meals.find(({ date, meal }) => date === lunch.date && meal === 'dinner')?.recipeId !== lunch.recipeId)).toBe(true)
  expect(lunches.every(({ recipeId }, index) => index < 2 || lunches[index - 1].recipeId !== recipeId || lunches[index - 2].recipeId !== recipeId)).toBe(true)
  expect(new Set(draft.batches.map(({ recipeId }) => recipeId)).size).toBe(draft.batches.length)
  expect(draft.batches.length).toBeLessThan(meals.length)
  expect(draft.selectedRoutes.some(({ pattern }) => pattern === 'prior-meal-leftovers')).toBe(true)
}, 20_000)

it('permits a third consecutive lunch when the available reviewed choices require it', () => {
  const overlay = applyHouseholdPrepReviews(base.slice(0, 1), [review(0, { fridgeHours: 72 })])
  const request = buildGenerateWeekPreviewRequest({
    ...config, includedMeals: { breakfast: false, lunch: true, dinner: false },
    lunchDays: [2, 3, 4], portions: { breakfast: 2, lunch: 1, dinner: 2 }, overrides: {},
    initialPrepWindow: { date: '2026-12-02', start: '06:30', end: '08:00' },
    personalRecipes: overlay.recipes, personalAssessments: overlay.assessments, prices: [],
  })
  const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options })
  expect(draft.status).toBe('complete')
  expect(draft.meals.filter(({ status }) => status === 'planned')).toHaveLength(3)
  expect(draft.selectedRoutes.some(({ cookingWindowId }) => cookingWindowId === 'cooking-window-initial-prep')).toBe(true)
})

it('does not mistake rice bran oil for cooked rice', () => {
  const recipe = structuredClone(base[0])
  recipe.requirements = [
    { ...recipe.requirements[0], originalText: '2 tbsp peanut, rice bran or canola oil', optional: false },
    { ...recipe.requirements[1], originalText: '1 tbsp rice vinegar', optional: false },
  ]
  expect(recipeContainsRice(recipe)).toBe(false)
  expect(applyHouseholdPrepReviews([recipe], [review(0, { fridgeHours: 72 })]).assessments).toHaveLength(1)
  recipe.requirements[1].originalText = 'Steamed rice, for serving'
  expect(recipeContainsRice(recipe)).toBe(true)
})
