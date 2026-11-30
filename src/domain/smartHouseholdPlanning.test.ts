import { describe, expect, it } from 'vitest'
import { libraryIngredients, libraryRecipes } from '../data/recipeLibrary'
import { buildPersonalRecipeRevision, emptyPersonalRecipeLibrary, enableReviewedImports, importedRecipeToPersonalInput, ingredientNeedsPlanningReview } from './personalRecipesV3'
import { buildGenerateWeekPreviewRequest } from './generateWeekPreview'
import { generateWeekDraft } from './weekGeneratorV3'
import { createBasketPricer } from './basketPricing'
import { loadEatingHistory, saveEatingHistory } from './householdPlanning'

const date = '2026-11-29T08:30:00.000Z'
const ids = ['92000000-0000-4000-8000-000000000001', '92000000-0000-4000-8000-000000000002', '92000000-0000-4000-8000-000000000003']
const groceries = libraryIngredients.filter(({ id }) => ['ingredient-flour', 'ingredient-sugar'].includes(id))
const recipes = ids.map((id, index) => {
  const ingredient = groceries[index < 2 ? 0 : 1]
  const input = importedRecipeToPersonalInput(libraryRecipes[0], date)
  return buildPersonalRecipeRevision({ ...input, personalRecipeId: id, title: `Meal ${index + 1}`, servings: 2, totalMinutes: 20, activeMinutes: 10,
    ingredients: [{ ingredientId: ingredient.id, variantId: ingredient.variants[0].id, amount: 200, unit: 'g', optional: false }] }, libraryIngredients)
})
const config = {
  weekStart: '2026-11-30', timeZone: 'America/Los_Angeles', mode: 'real' as const,
  includedMeals: { breakfast: false, lunch: false, dinner: true },
  portions: { breakfast: 2, lunch: 2, dinner: 2 }, dinnerDays: [0],
  saturdayPrep: false, sundayPrep: false, officeLunches: true, maxDinnerActiveMinutes: 45,
  avoidedRecipeIds: [], preferredRecipeIds: [], personalRecipes: recipes,
}
const generate = (request: ReturnType<typeof buildGenerateWeekPreviewRequest>) =>
  generateWeekDraft({ request, ingredients: libraryIngredients, options: { maxSearchNodes: 200, maxCompleteSolutions: 25 } })

describe('smart household planning', () => {
  it('changes the recommendation from ratings and recent meals, with an adjustable lookback', () => {
    const high = buildGenerateWeekPreviewRequest({ ...config, ratings: { [ids[1]]: 5, [ids[2]]: 1 } })
    const recent = { ...high, recentMeals: [{ recipeId: ids[1], servedAt: date }] }
    expect(generate(high).selectedRoutes[0].recipeId).toBe(ids[1])
    expect(generate(recent).selectedRoutes[0].recipeId).toBe(ids[0])
    expect(generate({ ...recent, recentLookbackDays: 0 }).selectedRoutes[0].recipeId).toBe(ids[1])
  })

  it('picks reuse across the basket even when the standalone package is cheaper', () => {
    const request = buildGenerateWeekPreviewRequest({
      ...config, dinnerDays: [0, 1],
      overrides: { '2026-11-30-dinner': { lockedRecipeId: ids[0] } },
      prices: groceries.map((ingredient, index) => ({ ingredientId: ingredient.id, variantId: ingredient.variants[0].id, amount: 500, unit: 'g', dollars: index === 0 ? 5 : 3, perishable: false })),
    })
    const draft = generate(request)
    expect(draft.meals.find(({ date, meal }) => date === '2026-12-01' && meal === 'dinner')?.recipeId).toBe(ids[1])
    expect(createBasketPricer(libraryIngredients, request.prices!)(draft.groceryDemand)).toMatchObject({ beforePantry: 5, checkout: 5, unpriced: 0 })
    const disliked = { ...request, preferences: { ...request.preferences, householdRecipePreferences: [{ recipeId: ids[1], likedVotes: 0, dislikedVotes: 1, unknownVotes: 1 }] } }
    expect(generate(disliked).meals.find(({ date, meal }) => date === '2026-12-01' && meal === 'dinner')?.recipeId).toBe(ids[2])
  })

  it('stores actual meal records without duplicates and enables complete imports without overwriting edits', () => {
    window.localStorage.clear()
    const complete = libraryRecipes.filter((recipe) => !recipe.requirements.some(ingredientNeedsPlanningReview)).slice(0, 5)
    const inputs = complete.map((recipe) => importedRecipeToPersonalInput(recipe, date))
    const result = enableReviewedImports(window.localStorage, emptyPersonalRecipeLibrary(), inputs, libraryIngredients)
    expect(result.recipes.map(({ personalRecipeId }) => personalRecipeId)).toEqual(complete.map(({ id }) => id))
    expect(() => enableReviewedImports(window.localStorage, result, inputs, libraryIngredients)).toThrow(/already enabled/)
    saveEatingHistory({ id: 'meal', recipeId: ids[1], servedAt: date, feedback: 'cooked' })
    saveEatingHistory({ id: 'meal', recipeId: ids[1], servedAt: date, feedback: 'liked' })
    expect(loadEatingHistory()).toEqual([{ id: 'meal', recipeId: ids[1], servedAt: date, feedback: 'liked' }])
    saveEatingHistory({ id: 'meal' })
    expect(loadEatingHistory()).toEqual([])
    window.localStorage.clear()
  })
})
