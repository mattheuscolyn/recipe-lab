import { canonicalIngredientSchema, type CanonicalIngredient } from '../domain/catalog'
import { pilotIngredients, packageOffers } from './baseIngredients'
import bulkIngredients from './bulkIngredientDefinitions.json'
import { expandedIngredients } from './expandedIngredients'

const additionalForms: Partial<Record<string, CanonicalIngredient['variants']>> = {
  'ingredient-garlic': [{ id: 'variant-garlic-fresh-volume', label: 'Fresh · measured by volume', form: 'fresh', recipeUnit: 'tsp' }],
  'ingredient-green-onion': [{ id: 'variant-green-onion-fresh-volume', label: 'Fresh · measured by volume', form: 'fresh', recipeUnit: 'cup' }],
  'ingredient-soy-sauce': [{ id: 'variant-soy-sauce-low-sodium', label: 'Low-sodium', form: 'liquid', recipeUnit: 'tbsp' }],
  'ingredient-ginger': [{ id: 'variant-ginger-fresh-pieces', label: 'Fresh · measured as pieces', form: 'fresh', recipeUnit: 'item' }],
  'ingredient-rice-vinegar': [{ id: 'variant-rice-vinegar-unseasoned', label: 'Unseasoned', form: 'liquid' }],
  'ingredient-ground-beef': [{ id: 'variant-ground-beef-80', label: '80% lean', form: 'raw' }],
  'ingredient-tofu': [{ id: 'variant-tofu-silken', label: 'Silken', form: 'fresh' }],
  'ingredient-salt': [{ id: 'variant-salt-kosher', label: 'Kosher', form: 'coarse' }],
  'ingredient-flour': [{ id: 'variant-flour-volume', label: 'Standard · measured by volume', form: 'dry', recipeUnit: 'tbsp' }],
  'ingredient-red-pepper-flakes': [{ id: 'variant-red-pepper-flakes-volume', label: 'Flakes · measured by volume', form: 'dried', recipeUnit: 'tsp' }],
  'ingredient-olive-oil': [{ id: 'variant-olive-oil-unspecified', label: 'Unspecified', form: 'liquid' }],
  'ingredient-sesame-oil': [{ id: 'variant-sesame-oil-unspecified', label: 'Unspecified', form: 'liquid' }],
  'ingredient-tuna': [{ id: 'variant-tuna-canned-oil', label: 'Canned in oil', form: 'canned', recipeUnit: 'can' }],
  'ingredient-black-beans': [{ id: 'variant-black-beans-cans', label: 'Canned · measured by can', form: 'canned', recipeUnit: 'can' }],
  'ingredient-onion': [{ id: 'variant-onion-red-volume', label: 'Red · measured by volume', form: 'fresh', recipeUnit: 'tbsp' }],
  'ingredient-sugar': [{ id: 'variant-sugar-volume', label: 'Granulated · measured by volume', form: 'dry', recipeUnit: 'tsp' }],
  'ingredient-spinach': [{ id: 'variant-spinach-fresh-weight', label: 'Fresh · measured by weight', form: 'fresh', recipeUnit: 'oz_mass' }],
  'ingredient-parmesan': [{ id: 'variant-parmesan-volume', label: 'Measured by volume', form: 'cheese', recipeUnit: 'cup' }],
}

const usableCatalog = [...pilotIngredients, ...expandedIngredients].map((ingredient) => ({
  ...ingredient,
  aliases: ingredient.id === 'ingredient-green-onion'
    ? [...new Set([...ingredient.aliases, 'Green onions', 'Scallion', 'Scallions'])]
    : ingredient.aliases,
  variants: [...ingredient.variants, ...(additionalForms[ingredient.id] ?? [])],
}))
const added = [
  { id: 'ingredient-cilantro', displayName: 'Cilantro', aliases: ['Cilantro leaves', 'Fresh cilantro'], baseUnit: 'tbsp', variants: [{ id: 'variant-cilantro-fresh', label: 'Fresh', form: 'fresh' }] },
  { id: 'ingredient-honey', displayName: 'Honey', baseUnit: 'tbsp', variants: [{ id: 'variant-honey-liquid', label: 'Liquid', form: 'liquid' }] },
  { id: 'ingredient-miso', displayName: 'Miso', aliases: ['White miso'], baseUnit: 'tbsp', variants: [{ id: 'variant-miso-white', label: 'White', form: 'paste' }] },
]

// Old recipe and week snapshots can still resolve their original IDs.
export const libraryIngredients = canonicalIngredientSchema.array().parse([...usableCatalog, ...added, ...bulkIngredients])
export { packageOffers }
