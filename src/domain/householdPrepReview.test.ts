import { describe, expect, it } from 'vitest'
import { libraryIngredients, libraryRecipes } from '../data/recipeLibrary'
import { buildPersonalRecipeRevision, importedRecipeToPersonalInput } from './personalRecipesV3'
import { applyHouseholdPrepReviews, prepReviewSchema, recipeContainsRice, type PrepReview } from './householdPrepReview'
import { buildGenerateWeekPreviewRequest, type GenerateWeekPreviewConfiguration } from './generateWeekPreview'
import { generateWeekDraft } from './weekGeneratorV3'
import { createBasketPricer } from './basketPricing'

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
  })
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

it('does not mistake rice bran oil or an omitted rice side for cooked rice', () => {
  const recipe = structuredClone(base[0])
  recipe.requirements = [
    { ...recipe.requirements[0], originalText: '2 tbsp peanut, rice bran or canola oil', optional: false },
    { ...recipe.requirements[1], originalText: 'Steamed rice, for serving', optional: true },
  ]
  expect(recipeContainsRice(recipe)).toBe(false)
  expect(applyHouseholdPrepReviews([recipe], [review(0, { fridgeHours: 72 })]).assessments).toHaveLength(1)
  recipe.requirements[1].optional = false
  expect(recipeContainsRice(recipe)).toBe(true)
})
