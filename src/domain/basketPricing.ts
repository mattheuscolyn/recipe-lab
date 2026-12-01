import { appStorage } from '../cloud/storage'
import { z } from 'zod'
import { unitCodeSchema, type CanonicalIngredient, type PackageOffer } from './catalog'
import { calculatePackagePurchase } from './grocery'
import type { BatchGroceryDemand } from './planningGroceryV3'

export const localPriceSchema = z.object({
  ingredientId: z.string(), variantId: z.string(),
  amount: z.number().finite().positive(), unit: unitCodeSchema,
  dollars: z.number().finite().nonnegative(), perishable: z.boolean(),
})
export type LocalPrice = z.infer<typeof localPriceSchema>
const priceKey = ({ ingredientId, variantId }: LocalPrice) => `${ingredientId}:${variantId}`
const storageKey = 'recipe-lab.local-prices.v1'

// Illustrative US household estimates in USD. These are editable planning assumptions.
const estimates: Record<string, [number, LocalPrice['unit'], number, boolean]> = {
  'olive oil': [500, 'ml', 9, false], 'extra virgin olive oil': [500, 'ml', 9, false],
  'vegetable oil': [1, 'l', 5, false], 'all purpose flour': [2, 'kg', 4, false],
  'rice': [1, 'kg', 4, false], 'pasta': [454, 'g', 2, false], 'spaghetti': [454, 'g', 2, false],
  'onion': [1, 'item', 0.9, true], 'yellow onions': [1, 'item', 0.9, true],
  'garlic': [1, 'head', 0.8, true], 'carrot': [1, 'item', 0.45, true],
  'carrots': [1, 'item', 0.45, true], 'egg': [12, 'item', 4, true],
  'large eggs': [12, 'item', 4, true], 'eggs': [12, 'item', 4, true],
  'milk': [1, 'l', 2.8, true], 'butter': [454, 'g', 5, true],
  'lemon': [1, 'item', 0.8, true], 'lime': [1, 'item', 0.65, true],
  'tomato': [1, 'item', 0.9, true], 'tomatoes': [1, 'item', 0.9, true],
  'potato': [1, 'item', 0.8, true], 'potatoes': [1, 'item', 0.8, true],
  'vegetable broth': [946, 'ml', 2.8, true], 'chicken broth': [946, 'ml', 2.8, true],
  'salt': [737, 'g', 2, false], 'diced tomatoes': [411, 'g', 1.5, false],
  'black beans': [425, 'g', 1.4, false], 'ground beef': [454, 'g', 6.5, true],
  'chicken breasts': [454, 'g', 5, true], 'boneless skinless chicken breasts': [454, 'g', 5, true],
  'ground turkey': [454, 'g', 5, true], 'soy sauce': [444, 'ml', 3.5, false],
  'granulated sugar': [1, 'kg', 3, false], 'red bell pepper': [1, 'item', 1.5, true],
}

export function loadLocalPrices(ingredients: CanonicalIngredient[]): LocalPrice[] {
  const defaults = ingredients.flatMap((ingredient) => {
    const estimate = estimates[ingredient.displayName.toLowerCase().replace(/[^a-z0-9]+/g, ' ')]
    if (!estimate) return []
    const [amount, unit, dollars, perishable] = estimate
    return ingredient.variants.filter((variant) => {
      try {
        calculatePackagePurchase({ amount: 1, unit: ingredient.baseUnit }, ingredient, toOffer({ ingredientId: ingredient.id, variantId: variant.id, amount, unit, dollars, perishable }))
        return true
      } catch { return false }
    }).map(({ id }) => ({ ingredientId: ingredient.id, variantId: id, amount, unit, dollars, perishable }))
  })
  const byKey = new Map(defaults.map((item) => [priceKey(item), item]))
  for (const item of readOverrides()) byKey.set(priceKey(item), item)
  return [...byKey.values()]
}

function readOverrides() {
  try { return localPriceSchema.array().parse(JSON.parse(appStorage().getItem(storageKey) ?? '[]')) } catch { return [] }
}

export function saveLocalPrice(price: LocalPrice) {
  const validated = localPriceSchema.parse(price)
  const next = [...readOverrides().filter((item) => priceKey(item) !== priceKey(validated)), validated]
  appStorage().setItem(storageKey, JSON.stringify(next))
}

function toOffer(price: LocalPrice): PackageOffer {
  return {
    id: 'offer-local-estimate', canonicalIngredientId: price.ingredientId, variantId: price.variantId,
    packageQuantity: { amount: price.amount, unit: price.unit, approximate: true }, usableYield: null,
    totalPrice: price.dollars, conversionNote: null, currency: 'USD', retailer: 'Household estimate',
    sourceUrl: null, observedAt: '2026-11-29', estimate: true,
  }
}

export function createBasketPricer(ingredients: CanonicalIngredient[], prices: LocalPrice[]) {
  const catalog = new Map(ingredients.map((ingredient) => [ingredient.id, ingredient]))
  const offers = new Map(prices.map((price) => [priceKey(price), price]))
  return (demand: BatchGroceryDemand) => {
    let beforePantry = 0
    let checkout = 0
    let perishableRemainderValue = 0
    let unpriced = 0
    const unknownItems: { name: string; variant: string; reason: string }[] = []
    const leftovers: { name: string; amount: number; unit: string; perishable: boolean }[] = []
    for (const line of demand.lines) {
      const price = offers.get(`${line.canonicalIngredientId}:${line.variantId}`)
      const ingredient = catalog.get(line.canonicalIngredientId)
      if (!price || !ingredient || line.total === null || line.pantry.toBuy === null) {
        if (line.total !== 0) {
          unpriced++
          unknownItems.push({ name: line.name, variant: line.variant, reason: line.total === null || line.pantry.toBuy === null ? 'Quantity needs review' : 'Package price missing' })
        }
        continue
      }
      try {
        const offer = toOffer(price)
        const gross = calculatePackagePurchase({ amount: line.total, unit: line.unit }, ingredient, offer)
        const net = calculatePackagePurchase({ amount: line.pantry.toBuy, unit: line.unit }, ingredient, offer)
        beforePantry += gross.estimatedCheckoutCost
        checkout += net.estimatedCheckoutCost
        const unused = net.unused.amount
        if (unused > 0.0001) {
          leftovers.push({ name: line.name, amount: unused, unit: line.unit, perishable: price.perishable })
          if (price.perishable && net.usablePurchased.amount > 0) perishableRemainderValue += net.estimatedCheckoutCost * unused / net.usablePurchased.amount
        }
      } catch {
        unpriced++
        unknownItems.push({ name: line.name, variant: line.variant, reason: 'Package units are incompatible' })
      }
    }
    return { beforePantry, checkout, unpriced, unknownItems, leftovers, perishableRemainderValue }
  }
}
