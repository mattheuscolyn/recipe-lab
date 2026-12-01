import { assertCatalog } from '../domain/catalogValidation'
import batch from './bulkRecipeBatch.json'
import bulkIngredients from './bulkIngredientDefinitions.json'
import { pilotCatalog } from './pilotCatalog'

export const recipeLibrary = assertCatalog({
  recipes: [...pilotCatalog.recipes, ...batch.recipes],
  ingredients: [...pilotCatalog.ingredients, ...bulkIngredients],
  offers: pilotCatalog.offers,
})

export const libraryIngredients = recipeLibrary.ingredients
export const libraryRecipes = recipeLibrary.recipes
