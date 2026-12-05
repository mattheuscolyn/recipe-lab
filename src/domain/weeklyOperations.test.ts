import { WORKSPACE_SCOPE_KEY, WORKSPACE_MEAL_FEEDBACK_KEY } from './workspaceKeys'
import { describe, expect, it } from 'vitest'
import { libraryIngredients, libraryRecipes } from '../data/recipeLibrary'
import { buildPersonalRecipeRevision, importedRecipeToPersonalInput } from './personalRecipesV3'
import { applyHouseholdPrepReviews, type PrepReview } from './householdPrepReview'
import { buildGenerateWeekPreviewRequest } from './generateWeekPreview'
import { generateWeekDraft, recentRecipeIds } from './weekGeneratorV3'
import { previewPersonalDataV3Migration } from './personalDataV3'
import { emptyPersonalData } from './personalData'
import { commitAcceptedWeekPlan, loadAcceptedWeekPlan, reviewWeekDraftAcceptance, savedWeekFor } from './weekDraftAcceptanceV3'
import { confirmGroceryPurchase, discardPrepared, emptyMealFeedback, emptyWeeklyOperations, outstandingShoppingDemand, pantryAvailability, recordBatchPreparation, recordMealEaten, recordMealFeedback, remainingPrepared, updateWeeklyOperations, WEEKLY_OPERATIONS_KEY } from './weeklyOperations'
import { combineMealVotes, loadEatingHistory, loadRecordedMealPreferences } from './householdPlanning'
import { exportHousehold, restoreHousehold, reviewHouseholdImport } from './householdTransfer'

const weekOne = '2026-11-30'
const weekTwo = '2026-12-07'
const fixtureAt = '2026-11-23T18:00:00.000Z'
const now = '2026-12-06T20:00:00.000Z'
const zone = 'America/Los_Angeles'
const titles = ['Three Sisters soup (corn, bean and squash)', 'Chickpea and vegetable curry', 'Whitefish tacos', 'Turkey stir-fry', 'Chicken Tikka', '20-Minute Beef Stroganoff', 'Adult Macaroni and Cheese', 'Za’atar chicken sheet pan dinner']
const base = titles.map((title) => buildPersonalRecipeRevision(importedRecipeToPersonalInput(libraryRecipes.find((recipe) => recipe.title === title)!, fixtureAt), libraryIngredients))
// Handling reviews are controlled test fixtures. Titles, ingredients and yields come from the actual library.
const storageReview = (index: number, partial: Partial<PrepReview> = {}): PrepReview => ({
  recipeId: base[index].identity.recipeId, revisionId: base[index].identity.revisionId, reviewedAt: fixtureAt,
  prep: true, quality: 'good', fridgeHours: 72, freezer: true, rice: false, lowOdor: true,
  lunch: true, assembly: 'none', reheat: 'suitable', activeMinutes: 3, elapsedMinutes: 8,
  instructions: 'Test household assessment only. Use safe cooling and the reviewed direct reheat method.', ...partial,
})
const overlay = applyHouseholdPrepReviews(base, [storageReview(0), storageReview(1, { prep: false, freezer: false, fridgeHours: 24 })])
const options = { maxSearchNodes: 12_000, maxOptionsPerRequirement: 10, maxCompleteSolutions: 8, maxRoutes: 1_200, maxPrepWindowsPerRoute: 1, maxStoredMealsPerBatch: 4 }
const requestFor = (weekStart: string, additional: Partial<Parameters<typeof buildGenerateWeekPreviewRequest>[0]> = {}) => buildGenerateWeekPreviewRequest({
  weekStart, timeZone: zone, mode: 'real',
  includedMeals: { breakfast: false, lunch: true, dinner: true },
  lunchDays: [0, 1, 2, 3, 4], portions: { breakfast: 2, lunch: 2, dinner: 2 },
  sundayPrep: true, maxDinnerActiveMinutes: 45, officeLunches: true,
  avoidedRecipeIds: [], preferredRecipeIds: [], personalRecipes: overlay.recipes, personalAssessments: overlay.assessments, ...additional,
})
const storage = window.localStorage

describe('weekly household execution', () => {
  it.each([false, true])('shops, cooks, rates a meal and plans the next week (shared workspace %s)', (shared) => {
    storage.clear()
    if (shared) storage.setItem(WORKSPACE_SCOPE_KEY, 'fixture-workspace')
    const request = requestFor(weekOne)
    const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options })
    expect(draft.status).toBe('complete')
    const source = previewPersonalDataV3Migration(emptyPersonalData(), { timeZone: zone, knownRecipeIds: new Set() }).data
    const reviewed = reviewWeekDraftAcceptance({ mode: 'real', request, draft, current: source, acceptedAt: fixtureAt })
    expect(reviewed.candidate, JSON.stringify(reviewed.blockers)).toBeTruthy()
    const plan = reviewed.candidate!
    const saved = commitAcceptedWeekPlan(storage, plan, { expectedFingerprint: null, activationEnabled: true })
    expect(saved.persisted).toBe(true)
    const prep = draft.selectedRoutes.find(({ pattern, cookingWindowId }) => pattern === 'dedicated-prep' && cookingWindowId === 'cooking-window-sunday-prep')!
    const batchId = prep.routeId.replace(/^route-/, 'batch-')
    const batch = draft.batches.find((entry) => entry.batchId === batchId)!
    const line = draft.groceryDemand.lines.find(({ contributions }) => contributions.some((entry) => entry.batchId === batchId && entry.amount && !entry.approximate))!
    expect(line).toBeDefined()
    const amount = line.contributions.filter((entry) => entry.batchId === batchId).reduce((sum, entry) => sum + (entry.amount ?? 0), 0)
    const completedAt = prep.expectedReadyAt!
    const expiring = { id: 'dated-lot', canonicalIngredientId: line.canonicalIngredientId, variantId: line.variantId, unit: line.unit, quantity: line.knownSubtotal * 10, bestBy: '2026-11-29', note: '' }
    const datedDemand = outstandingShoppingDemand(plan, emptyWeeklyOperations(), [expiring], libraryIngredients, '2026-11-29T16:00:00.000Z')
    expect(datedDemand.lines.find(({ variantId }) => variantId === line.variantId)?.pantry.applied).toBeCloseTo(amount)
    const expiredDemand = outstandingShoppingDemand(plan, emptyWeeklyOperations(), [expiring], libraryIngredients, '2026-12-01T00:00:00.000Z')
    expect(expiredDemand.lines.find(({ variantId }) => variantId === line.variantId)?.pantry.applied).toBe(0)
    const purchase = { week: weekOne, line, amount: line.knownSubtotal * 20 + 20, bestBy: null, purchasedAt: '2026-11-29T16:00:00.000Z' }
    const purchased = updateWeeklyOperations(storage, (current) => confirmGroceryPurchase(current, [], purchase))
    expect(() => confirmGroceryPurchase(purchased, [], purchase)).toThrow(/already confirmed/)
    const remainingToBuy = outstandingShoppingDemand(plan, purchased, purchased.pantry!, libraryIngredients, purchase.purchasedAt)
    expect(remainingToBuy.lines.find(({ variantId }) => variantId === line.variantId)?.pantry.knownToBuy).toBe(0)
    const frozen = draft.allocations.filter(({ source, service }) => source.kind === 'planned-batch' && source.batchId === batchId && service === 'frozen-leftover').reduce((sum, entry) => sum + entry.amount.amount, 0)
    const input = {
      batchId, amount: batch.plannedOutput.amount, completedAt, storageStartedAt: completedAt,
      frozen: frozen ? { startedAt: completedAt, amount: frozen } : undefined, now,
    }
    const laterPurchase = confirmGroceryPurchase(emptyWeeklyOperations(), [], { ...purchase, purchasedAt: '2026-11-30T20:00:00.000Z' })
    expect(recordBatchPreparation(laterPurchase, [], plan, libraryIngredients, input).pantry).toEqual(laterPurchase.pantry)
    const cooked = updateWeeklyOperations(storage, (current) => recordBatchPreparation(current, [], plan, libraryIngredients, input))
    expect(cooked.pantry![0].quantity).toBeCloseTo(purchase.amount - amount)
    expect(cooked.pantry![0].note).toContain('Partial package')
    expect(() => recordBatchPreparation(cooked, [], plan, libraryIngredients, input)).toThrow(/already prepared/)
    expect(outstandingShoppingDemand(plan, cooked, cooked.pantry!, libraryIngredients, purchase.purchasedAt).lines.flatMap(({ contributions }) => contributions).every((entry) => entry.batchId !== batchId)).toBe(true)
    const lunch = draft.meals.find(({ mealRequirementId, service }) => prep.mealRequirementIds.includes(mealRequirementId) && service === 'refrigerated-leftover')!
    const servedAt = request.mealRequirements.find(({ mealRequirementId }) => mealRequirementId === lunch.mealRequirementId)!.intendedAt!
    const consumption = { requirementId: lunch.mealRequirementId, portions: 2, servedAt, now }
    expect(() => recordMealEaten(cooked, plan, { ...consumption, servedAt: completedAt })).toThrow(/local calendar date/)
    const noRefrigeration = recordBatchPreparation(purchased, [], plan, libraryIngredients, { ...input, storageStartedAt: null })
    expect(() => recordMealEaten(noRefrigeration, plan, consumption)).toThrow(/reviewed refrigerated window/)
    const eaten = updateWeeklyOperations(storage, (current) => recordMealEaten(current, plan, consumption))
    expect(() => recordMealEaten(eaten, plan, consumption)).toThrow(/already recorded/)
    expect(remainingPrepared(eaten, batchId)).toBeLessThan(remainingPrepared(cooked, batchId))
    if (frozen) {
      const frozenMeal = draft.meals.find(({ mealRequirementId, service }) => prep.mealRequirementIds.includes(mealRequirementId) && service === 'frozen-leftover')!
      const frozenAt = request.mealRequirements.find(({ mealRequirementId }) => mealRequirementId === frozenMeal.mealRequirementId)!.intendedAt!
      const frozenEaten = recordMealEaten(eaten, plan, { requirementId: frozenMeal.mealRequirementId, portions: 2, servedAt: frozenAt, now })
      expect(remainingPrepared(frozenEaten, batchId, 'frozen')).toBeLessThan(frozen)
      expect(remainingPrepared(discardPrepared(frozenEaten, batchId, 'frozen'), batchId, 'frozen')).toBe(0)
    }
    const rated = updateWeeklyOperations(storage, (current) => recordMealFeedback(current, lunch.mealRequirementId, { ...emptyMealFeedback, personA: 'loved', personB: 'disliked', makeAgain: true }))
    if (shared) {
      const rawStock = JSON.parse(storage.getItem(WEEKLY_OPERATIONS_KEY)!)
      expect(rawStock.eaten[lunch.mealRequirementId].feedback).toEqual(emptyMealFeedback)
      expect(JSON.parse(storage.getItem(WORKSPACE_MEAL_FEEDBACK_KEY)!)[lunch.mealRequirementId].personA).toBe('loved')
      expect(saved.envelope?.current.personalData.migrationRecovery).toBeNull()
      expect(saved.envelope?.current.request.preferences.householdRecipePreferences).toEqual([])
    }
    expect(loadEatingHistory()).toEqual([expect.objectContaining({ recipeId: lunch.recipeId, servedAt })])
    const feedback = loadRecordedMealPreferences()
    expect(feedback.byRecipe[lunch.recipeId!]).toEqual({ personA: 5, personB: 1 })
    expect(combineMealVotes({}, feedback)[lunch.recipeId!]).toEqual({ personA: 'like', personB: 'dislike' })

    const weekTwoRequest = requestFor(weekTwo, { recentMeals: loadEatingHistory(), historyAsOf: '2026-12-06', pantry: pantryAvailability(rated.pantry!, '2026-12-06'), householdVotes: combineMealVotes({}, feedback) })
    expect(recentRecipeIds(weekTwoRequest).has(lunch.recipeId!)).toBe(true)
    const next = generateWeekDraft({ request: weekTwoRequest, ingredients: libraryIngredients, options })
    expect(next.status).toBe('complete')
    const reused = next.groceryDemand.lines.find(({ variantId }) => variantId === line.variantId)
    expect(reused?.pantry.applied).toBeGreaterThan(0)
    expect(reused?.pantry.knownToBuy).toBe(0)
    const accepted = reviewWeekDraftAcceptance({ mode: 'real', request: weekTwoRequest, draft: next, current: saved.envelope!.current.personalData, acceptedAt: now }).candidate!
    expect(commitAcceptedWeekPlan(storage, accepted, { expectedFingerprint: saved.envelope!.fingerprint, activationEnabled: true }).persisted).toBe(true)
    expect(savedWeekFor(loadAcceptedWeekPlan(storage).envelope, weekOne)?.current.draft.meals).toEqual(draft.meals)

    const copy = exportHousehold(storage, now)
    const substitute = new Map<string, string>()
    const phone = { getItem: (key: string) => substitute.get(key) ?? null, setItem: (key: string, value: string) => { substitute.set(key, value) }, removeItem: (key: string) => { substitute.delete(key) } }
    restoreHousehold(phone, reviewHouseholdImport(phone, copy), false)
    expect(loadAcceptedWeekPlan(phone).envelope?.current.request.horizon.start).toBe(weekTwo)
    expect(phone.getItem(WEEKLY_OPERATIONS_KEY)).toBe(storage.getItem(WEEKLY_OPERATIONS_KEY))
  }, 60_000)

  it('uses actual recency and two-person feedback to change a real dinner recommendation', () => {
    const [preferred, other] = [base[4], base[5]]
    const preferredId = preferred.identity.recipeId
    const config = {
      personalRecipes: [preferred, other], personalAssessments: [],
      lunchDays: [], dinnerDays: [0], sundayPrep: false, historyAsOf: '2026-12-06',
      ratings: { [preferredId]: 5 },
    }
    const selectDinner = (request: ReturnType<typeof requestFor>) => generateWeekDraft({ request, ingredients: libraryIngredients, options }).meals.find(({ status }) => status === 'planned')?.recipeId
    expect(selectDinner(requestFor(weekTwo, config))).toBe(preferredId)
    expect(selectDinner(requestFor(weekTwo, {
      ...config,
      recentMeals: [{ recipeId: preferredId, servedAt: now }],
      householdVotes: { [preferredId]: { personA: 'like', personB: 'dislike' } },
    }))).toBe(other.identity.recipeId)
  })

  it('previews an explicit snapshot conflict and rejects an unsupported backup without writes', () => {
    storage.clear()
    storage.setItem('recipe-lab.generated-grocery-checks.v1', '{"one":true}')
    const backup = exportHousehold(storage, now)
    storage.setItem('recipe-lab.generated-grocery-checks.v1', '{"two":true}')
    const reviewed = reviewHouseholdImport(storage, backup)
    expect(reviewed.conflicts).toHaveLength(1)
    expect(() => restoreHousehold(storage, reviewed, false)).toThrow(/Confirm/)
    expect(storage.getItem('recipe-lab.generated-grocery-checks.v1')).toBe('{"two":true}')
    expect(() => reviewHouseholdImport(storage, backup.replace('recipe-lab.generated-grocery-checks.v1', 'arbitrary-key'))).toThrow(/Unsupported/)
    const original = exportHousehold(storage, now)
    restoreHousehold(storage, reviewed, true)
    expect(storage.getItem('recipe-lab.generated-grocery-checks.v1')).toBe('{"one":true}')
    restoreHousehold(storage, reviewHouseholdImport(storage, original), true)
    expect(storage.getItem('recipe-lab.generated-grocery-checks.v1')).toBe('{"two":true}')
    expect(emptyWeeklyOperations().pantry).toBeNull()
  })
})
