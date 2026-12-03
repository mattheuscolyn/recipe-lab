import type { LocalPrice } from './basketPricing'
import type { UnitCode } from './catalog'
import type { RecipeV3 } from './recipeV3'
import { convertQuantity, dimensionOf, type Quantity } from './units'

export type PackagePriority = 'low' | 'balanced' | 'high'
export type PackageChoice = Readonly<Record<string, string>>
export type PurchasePart = { offer: LocalPrice; packages: number; usablePerPackage: number; usableUnit: UnitCode }
export type ShoppingOption = { id: string; parts: PurchasePart[]; checkout: number; usable: number; surplus: number; score: number }

export function purchaseVariant(ingredientId: string, variantId: string) {
  if (ingredientId === 'ingredient-rice-vinegar' && variantId === 'variant-rice-vinegar-default') return 'variant-rice-vinegar-unseasoned'
  if (ingredientId === 'ingredient-private-orzo' && variantId === 'variant-private-orzo') return 'variant-private-orzo-weight'
  return variantId
}

/** The existing dry orzo label gives 56 g per third cup. */
export function convertShoppingQuantity(quantity: Quantity, unit: UnitCode, ingredientId: string): Quantity {
  if (ingredientId === 'ingredient-private-orzo' && dimensionOf(quantity.unit) === 'volume' && dimensionOf(unit) === 'mass') {
    return convertQuantity({ amount: convertQuantity(quantity, 'cup').amount * 168, unit: 'g', approximate: true }, unit)
  }
  if (ingredientId === 'ingredient-private-orzo' && dimensionOf(quantity.unit) === 'mass' && dimensionOf(unit) === 'volume') {
    return convertQuantity({ amount: convertQuantity(quantity, 'g').amount / 168, unit: 'cup', approximate: true }, unit)
  }
  return convertQuantity(quantity, unit)
}

export const shoppingKey = (ingredientId: string, variantId: string) => `${ingredientId}:${purchaseVariant(ingredientId, variantId)}`

export function packageFrequency(recipes: readonly RecipeV3[] = []) {
  const counts = new Map<string, number>()
  const seen = new Set<string>()
  for (const recipe of recipes) {
    if (seen.has(recipe.identity.recipeId) || recipe.identity.lifecycle === 'retired') continue
    seen.add(recipe.identity.recipeId)
    const keys = new Set(recipe.requirements.filter((item) => !item.optional).map((item) => shoppingKey(item.canonicalIngredientId, item.variantId)))
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

type Offer = Omit<PurchasePart, 'packages'>

export function selectPackages(required: number, offers: Offer[], priority: PackagePriority, uses: number, selection?: string) {
  if (required <= 1e-9 || !offers.length) return { chosen: null, recommended: null, alternatives: [] as ShoppingOption[] }
  const choices = new Map<string, ShoppingOption>()
  const prices = { high: 1.5, balanced: 1, low: .75 }
  const packageCounts = (need: number, yieldAmount: number) => Math.max(1, Math.ceil(need / yieldAmount - 1e-9))
  const add = (parts: PurchasePart[]) => {
    const id = JSON.stringify(parts.map(({ offer, packages }) => [offer.id ?? JSON.stringify([offer.ingredientId, offer.variantId, offer.product, offer.amount, offer.unit, offer.dollars]), packages]).sort())
    if (choices.has(id)) return
    const full = parts.reduce((sum, part) => sum + part.usablePerPackage * part.packages, 0)
    const cost = parts.reduce((sum, part) => sum + part.offer.dollars * part.packages, 0)
    const surplus = Math.max(0, full - required)
    const shelf = parts.every(({ offer }) => !offer.perishable)
    const surplusValue = cost * surplus / full
    const reuse = shelf ? Math.min(1.25, surplusValue * .25, (surplus / required) * .45) * Math.min(uses, 5) / 5 : 0
    const waste = surplusValue * (shelf ? .06 : .6)
    choices.set(id, { id, parts, checkout: cost, usable: full, surplus, score: cost * prices[priority] + waste - reuse })
  }

  // Every single-product choice is considered. For mixtures, enumerate useful
  // prefixes and finish with the smallest whole count that meets the remainder.
  // Cap the number of prefixes for atypical quantities or very large catalogs.
  const prefixLimit = 4096
  let prefixes = 0
  const combine = (index: number, remaining: number, parts: PurchasePart[]) => {
    if (++prefixes > prefixLimit) return
    for (let i = index; i < offers.length; i++) {
      const item = offers[i]
      const count = packageCounts(remaining, item.usablePerPackage)
      add([...parts, { ...item, packages: count }])
      if (i === offers.length - 1) continue
      for (let used = 1; used < count && prefixes < prefixLimit; used++) {
        combine(i + 1, remaining - used * item.usablePerPackage, [...parts, { ...item, packages: used }])
      }
    }
  }
  for (const offer of offers) add([{ ...offer, packages: packageCounts(required, offer.usablePerPackage) }])
  if (offers.length > 1) combine(0, required, [])
  const ranked = [...choices.values()].sort((a, b) => a.score - b.score || a.checkout - b.checkout ||
    a.surplus - b.surplus || Number(b.parts.some(({ offer }) => offer.preferred)) - Number(a.parts.some(({ offer }) => offer.preferred)) || a.id.localeCompare(b.id))
  const recommended = ranked[0]
  const chosen = choices.get(selection ?? '') ?? recommended
  const alternative = ranked.filter(({ id }) => id !== recommended.id).slice(0, 3)
  const alternatives = chosen.id === recommended.id || alternative.some(({ id }) => id === chosen.id) ? alternative : [...alternative.slice(0, 2), chosen]
  return { chosen, recommended, alternatives }
}
