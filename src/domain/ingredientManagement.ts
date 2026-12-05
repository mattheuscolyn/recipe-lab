import { PRODUCT_METADATA_KEY } from './barcode'
import { householdKeys } from '../cloud/storage'
import { canonicalIngredientSchema, type CanonicalIngredient } from './catalog'
import { inspectPersonalRecipeLibrary, personalIngredientCatalog, persistPersonalRecipeLibrary } from './personalRecipesV3'
import { suspiciousIngredientName } from './ingredientNames'
import { convertQuantity } from './units'

export function ingredientSearchText(value: string) {
  return value.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim()
}

const legacyReferenceKey = 'recipe-lab.legacy-ingredient-refs.read-only'
const referenceSources: Record<string, string> = {
  'recipe-lab.personal-recipes.v1': 'My Recipes and recipe history',
  'recipe-lab.personal.v1': 'Pantry or meal history',
  'recipe-lab.personal.v3': 'Pantry or meal history',
  'recipe-lab.personal.v3.accepted-week': 'Saved weeks',
  'recipe-lab.personal.v3.accepted-week.pending': 'Pending week changes',
  'recipe-lab.weekly-operations.v1': 'Pantry, shopping, or cooking history',
  [legacyReferenceKey]: 'Previous pantry or planning records',
  [PRODUCT_METADATA_KEY]: 'Pantry product mappings',
  'recipe-lab.local-prices.v1': 'Ingredient prices',
}

function findReference(value: unknown, ingredientId: string, variants?: Set<string>): boolean {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((entry) => findReference(entry, ingredientId, variants))
  const record = value as Record<string, unknown>
  if ((record.ingredientId === ingredientId || record.canonicalIngredientId === ingredientId)
    && (!variants || (typeof record.variantId === 'string' && variants.has(record.variantId)))) return true
  return Object.values(record).some((entry) => findReference(entry, ingredientId, variants))
}

function referenceLabels(storage: Storage, ingredientId: string, variants?: Set<string>) {
  return [...new Set([...householdKeys, legacyReferenceKey].flatMap((key) => {
    const label = referenceSources[key]
    if (!label) return []
    const raw = storage.getItem(key)
    if (raw === null) return []
    try { return findReference(JSON.parse(raw), ingredientId, variants) ? [label] : [] }
    catch { throw new Error(`Check ${label} before changing units or removing ingredients.`) }
  }))]
}

function checkedLibrary(storage: Storage) {
  const result = inspectPersonalRecipeLibrary(storage)
  if (result.error || !result.library) throw new Error(result.error ?? 'My Recipes could not be opened.')
  return result.library
}

export function saveIngredientDefinition(storage: Storage, shared: CanonicalIngredient[], value: CanonicalIngredient) {
  const library = checkedLibrary(storage)
  const ingredient = canonicalIngredientSchema.parse(value)
  const catalog = personalIngredientCatalog(library, shared)
  const names = (item: CanonicalIngredient) => [item.displayName, ...item.aliases].map(ingredientSearchText)
  const previous = catalog.find(({ id }) => id === ingredient.id)
  const previousNames = new Set(previous ? names(previous) : [])
  const nextNames = names(ingredient)
  if ([ingredient.displayName, ...ingredient.aliases].some((name) => !previousNames.has(ingredientSearchText(name)) && suspiciousIngredientName(name))) throw new Error('Use the ingredient name alone. Put quantities and preparation on the recipe line or package.')
  if (nextNames.some((name) => !name) || new Set(nextNames).size !== nextNames.length) throw new Error('Use distinct names and aliases containing letters or numbers.')
  const duplicate = catalog.find((item) => item.id !== ingredient.id && names(item).some((name) => nextNames.includes(name) && !previousNames.has(name)))
  if (duplicate) throw new Error(`That name or alias matches ${duplicate.displayName}. Edit the existing ingredient or choose another name.`)
  if (previous && previous.baseUnit !== ingredient.baseUnit) {
    let compatible = true
    try { convertQuantity({ amount: 1, unit: previous.baseUnit }, ingredient.baseUnit, ingredient) } catch { compatible = false }
    if (!compatible) {
      const references = referenceLabels(storage, ingredient.id)
      if (references.length) throw new Error(`These units cannot be converted for ${references.join(', ')}. Keep its unit or create a separate ingredient.`)
    }
  }
  const removed = new Set(previous?.variants.filter(({ id }) => !ingredient.variants.some((variant) => variant.id === id)).map(({ id }) => id))
  if (removed.size) {
    const references = referenceLabels(storage, ingredient.id, removed)
    if (references.length) throw new Error(`Keep the removed form or update its references first in ${references.join(', ')}.`)
  }
  return persistPersonalRecipeLibrary(storage, library, {
    ...library,
    customIngredients: [...library.customIngredients.filter(({ id }) => id !== ingredient.id), ingredient],
  })
}

export function removeIngredientDefinition(storage: Storage, shared: CanonicalIngredient[], id: string) {
  const library = checkedLibrary(storage)
  if (shared.some((ingredient) => ingredient.id === id)) throw new Error('Shared catalog ingredients remain available.')
  const references = referenceLabels(storage, id)
  if (references.length) throw new Error(`Remove references in ${references.join(', ')} before deleting this ingredient.`)
  return persistPersonalRecipeLibrary(storage, library, { ...library, customIngredients: library.customIngredients.filter((ingredient) => ingredient.id !== id) })
}
