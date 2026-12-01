import { describe, expect, it } from 'vitest'
import { libraryIngredients, libraryRecipes } from '../data/recipeLibrary'
import { buildPersonalRecipeRevision, importedRecipeToPersonalInput, type PersonalRecipeLibrary } from './personalRecipesV3'
import { curatedRecipes, emptyRecipeNote, notePlanningSignals, saveRecipeNote, setRecipeInCollection } from './recipeNotes'
import { parseRecipeSource, recipeSourceUrl } from './recipeUrlImport'

describe('curated source import and notes', () => {
  it('reads linked facts without bringing over images or instructions, and leaves ambiguous values open', () => {
    const source = parseRecipeSource(JSON.stringify({ '@graph': [{
      '@type': 'Recipe', name: 'Publisher recipe', recipeYield: '4 servings',
      totalTime: 'PT1H15M', prepTime: 'PT20M',
      recipeIngredient: ['1–2 cups oats', '300 g unfamiliar ingredient', 'salt to taste'],
      nutrition: { calories: '123 kcal', proteinContent: '6 g' },
      recipeInstructions: 'Publisher prose is omitted.', image: 'https://www.canada.ca/photo.jpg',
    }] }), libraryIngredients)
    expect(source).toMatchObject({ title: 'Publisher recipe', servings: 4, totalMinutes: 75, prepMinutes: 20, nutrition: { caloriesKcal: 123, proteinG: 6 } })
    expect(source.ingredients[0]).toMatchObject({ amount: null, originalText: '1–2 cups oats' })
    expect(source.ingredients[1]).toMatchObject({ ingredientId: '', variantId: '', amount: 300 })
    expect(source).not.toHaveProperty('recipeInstructions')
    expect(source).not.toHaveProperty('image')
    expect(() => recipeSourceUrl('https://user:secret@example.com/food')).toThrow('public HTTPS')
    expect(() => recipeSourceUrl('http://example.com/food')).toThrow('public HTTPS')
  })

  it('preserves existing enabled revisions, protects nutrition provenance, and keeps personal feedback separate', () => {
    window.localStorage.clear()
    const input = { ...importedRecipeToPersonalInput(libraryRecipes[0], '2026-11-30T22:00:00.000Z'), reportedNutrition: { caloriesKcal: 100 } }
    const recipe = buildPersonalRecipeRevision(input, libraryIngredients)
    expect(recipe.nutrition).toMatchObject({ status: 'publisher-reported', basis: 'source-serving', caloriesKcal: { value: 100, confidence: 'reported' }, macros: { proteinG: { value: null } } })
    const id = input.personalRecipeId
    const library: PersonalRecipeLibrary = { schemaVersion: 1, customIngredients: [], recipes: [{ personalRecipeId: id, activeRevisionId: recipe.identity.revisionId, revisions: [{ input, recipe }] }] }
    expect(curatedRecipes(library)).toHaveLength(1)
    setRecipeInCollection(id, false)
    expect(curatedRecipes(library)).toHaveLength(0)
    expect(library.recipes[0].revisions).toHaveLength(1)
    saveRecipeNote(id, { ...emptyRecipeNote, rating: 4, prepAhead: 'no', officeLunch: 'no', makeAgain: true, lastCooked: '2026-11-29', reaction: 'Keep this private' })
    expect(notePlanningSignals()).toMatchObject({ ratings: { [id]: 4 }, notForPrep: [id], notForLunch: [id], makeAgain: [id], recentMeals: [{ recipeId: id }] })
    expect(recipe.suitability.storageModes).toHaveLength(0)
  })
})
