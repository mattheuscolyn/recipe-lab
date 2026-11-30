import { expect, it } from 'vitest'
import { pilotRecipes } from '../data/pilotCatalog'
import { libraryIngredients, libraryRecipes } from '../data/recipeLibrary'
import { buildGenerateWeekPreviewRequest } from './generateWeekPreview'
import { buildPersonalRecipeRevision, importedRecipeToPersonalInput } from './personalRecipesV3'
import { generateWeekDraft } from './weekGeneratorV3'

const imported = libraryRecipes.slice(pilotRecipes.length)
const capturedAt = '2026-11-29T19:00:00.000Z'

it('has stable distinct source IDs and preserves attribution and unknown quantities', () => {
  expect(libraryRecipes.length).toBeGreaterThanOrEqual(150)
  expect(libraryRecipes.length).toBeLessThanOrEqual(200)
  expect(libraryRecipes.slice(0, 25)).toEqual(pilotRecipes)
  expect(new Set(libraryRecipes.map(({ id }) => id)).size).toBe(libraryRecipes.length)
  expect(new Set(libraryRecipes.map(({ source }) => source.url)).size).toBe(libraryRecipes.length)
  expect(imported.every(({ source, methodSummary }) => source.reuse && source.rating === null && methodSummary.length === 1)).toBe(true)
  expect(imported.some(({ requirements }) => requirements.some(({ quantity, reviewNote }) => !quantity && reviewNote))).toBe(true)
})

it('plans seven fresh dinners with real imported choices under the interactive route budget', () => {
  // Simulate a household enabling source-linked facts without altering the public approval manifest.
  const recipes = imported.map((source) => buildPersonalRecipeRevision(importedRecipeToPersonalInput(source, capturedAt), libraryIngredients))
  const request = buildGenerateWeekPreviewRequest({
    weekStart: '2026-11-30', timeZone: 'America/Los_Angeles', mode: 'real',
    includedMeals: { breakfast: false, lunch: false, dinner: true },
    portions: { breakfast: 2, lunch: 2, dinner: 2 }, sundayPrep: false,
    maxDinnerActiveMinutes: 45, officeLunches: true, avoidedRecipeIds: [],
    preferredRecipeIds: [], personalRecipes: recipes,
  })
  const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options: { maxRoutes: 900, maxSearchNodes: 12_000, maxOptionsPerRequirement: 8, maxCompleteSolutions: 6, maxPrepWindowsPerRoute: 1, maxStoredMealsPerBatch: 3 } })
  expect(draft.status).toBe('complete')
  expect(draft.meals.filter(({ status, service }) => status === 'planned' && service === 'fresh')).toHaveLength(7)
  expect(new Set(draft.selectedRoutes.map(({ recipeId }) => recipeId)).size).toBeGreaterThan(3)
  expect(draft.groceryDemand.lines.length).toBeGreaterThan(10)
}, 30_000)
