import { canonicalIngredientSchema } from '../domain/catalog'
import { pilotIngredients, packageOffers } from './baseIngredients'
import bulkIngredients from './bulkIngredientDefinitions.json'
import { expandedIngredients } from './expandedIngredients'

export const libraryIngredients = canonicalIngredientSchema.array().parse([...pilotIngredients, ...expandedIngredients, ...bulkIngredients])
export { packageOffers }
