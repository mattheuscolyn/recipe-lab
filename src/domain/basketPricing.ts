import { appStorage } from '../cloud/storage'
import { z } from 'zod'
import { unitCodeSchema, type CanonicalIngredient, type PackageOffer, type UnitCode } from './catalog'
import { calculatePackagePurchase } from './grocery'
import type { BatchGroceryDemand } from './planningGroceryV3'
import { convertQuantity, ingredientForVariant } from './units'
import { packageFrequency, selectPackages, type PackageChoice, type PackagePriority, type ShoppingOption } from './packageSelection'
import type { RecipeV3 } from './recipeV3'

export const priceUnitSchema = z.enum([...unitCodeSchema.options, 'package', 'bag', 'bunch', 'jar', 'bottle', 'box'])
const priceYieldSchema = z.object({
  amount: z.number().finite().positive(),
  unit: unitCodeSchema,
  basis: z.enum(['measured', 'label-reported', 'estimated']),
  explanation: z.string().trim().min(1).max(500),
})
const positive = z.number().finite().positive()
const text = z.string().trim().max(300)
export const localPriceSchema = z.object({
  ingredientId: z.string(), variantId: z.string(),
  amount: positive, unit: priceUnitSchema,
  dollars: z.number().finite().nonnegative(), perishable: z.boolean(),
  id: z.string().min(1).optional(),
  preferred: z.boolean().optional(),
  source: z.enum(['sample', 'observed', 'imported']).optional(),
  product: text.optional(), retailer: text.optional(),
  observedDate: z.iso.date().optional(),
  productUrl: z.url({ protocol: /^https?$/ }).optional(),
  usableYield: priceYieldSchema.optional(),
  promotion: text.optional(),
  available: z.boolean().optional(),
})
// The workspace record remains an array. Retain opaque legacy rows and every
// imported field, even when the current editor cannot interpret them.
export const priceRecordsSchema = z.array(z.json())
export type LocalPrice = z.infer<typeof localPriceSchema>
export type PriceOption = LocalPrice & { id: string; source: NonNullable<LocalPrice['source']> }
const priceKey = ({ ingredientId, variantId }: Pick<LocalPrice, 'ingredientId' | 'variantId'>) => `${ingredientId}:${variantId}`
export const LOCAL_PRICES_KEY = 'recipe-lab.local-prices.v1'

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

const observationSchema = z.looseObject({
  id: z.string().optional(),
  product: z.string().optional(),
  retailer: z.string().nullish(),
  amount: z.number().nullish(),
  unit: z.string().nullish(),
  dollars: z.number().nullish(),
  observedAt: z.string().nullish(),
  note: z.string().nullish(),
  selected: z.boolean().optional(),
})
const legacySchema = z.looseObject({
  sourceProduct: z.string().nullish(),
  sourceUrl: z.string().nullish(),
  observedAt: z.string().nullish(),
  conversionNote: z.string().nullish(),
  sourceNote: z.string().nullish(),
  sourceObservations: z.array(z.unknown()).optional(),
})
const importedSelections: Record<string, string> = {
  'ingredient-chicken-breast': 'chicken-breast-hand-trimmed',
  'ingredient-private-asparagus': 'asparagus-loose',
  'ingredient-avocado': 'avocado-medium',
}
const priceUrlSchema = z.url({ protocol: /^https?$/ })
const valueDate = (value?: string | null) => z.iso.date().safeParse(value?.slice(0, 10)).data

function readPriceRows(storage: Pick<Storage, 'getItem'>) {
  return priceRecordsSchema.parse(JSON.parse(storage.getItem(LOCAL_PRICES_KEY) ?? '[]'))
}

export function readPriceBook(ingredients: CanonicalIngredient[], storage: Pick<Storage, 'getItem'> = appStorage()) {
  const catalog = new Map(ingredients.map((ingredient) => [ingredient.id, ingredient]))
  const options: PriceOption[] = []
  const references: { id: string; product?: string; retailer?: string | null; amount?: number | null; unit?: string | null; dollars?: number | null; observedAt?: string | null; note?: string | null; raw: unknown }[] = []
  const rows = readPriceRows(storage)
  const selectedObservations = new Map(rows.flatMap((row) => (legacySchema.safeParse(row).data?.sourceObservations ?? []).flatMap((raw) => {
    const observed = observationSchema.safeParse(raw).data
    return observed?.id && observed.selected ? [[observed.id, observed] as const] : []
  })))
  rows.forEach((row, index) => {
    const parsed = localPriceSchema.safeParse(row)
    const legacy = legacySchema.safeParse(row).data
    if (!parsed.success || !catalog.get(parsed.data.ingredientId)?.variants.some(({ id }) => id === parsed.data.variantId)) {
      references.push({ ...observationSchema.safeParse(row).data, id: `reference-${index}`, product: legacy?.sourceProduct ?? observationSchema.safeParse(row).data?.product, raw: row })
    } else {
      const price = parsed.data
      const observed = selectedObservations.get(importedSelections[price.ingredientId])
      const observation = observed?.amount === price.amount && observed?.unit === price.unit && observed?.dollars === price.dollars ? observed : undefined
      // Existing imports sometimes stored usable contents in the quantity field.
      // A literal net quantity on that same product label lets us keep both.
      const product = price.product ?? legacy?.sourceProduct ?? observation?.product
      const size = !price.id && legacy?.conversionNote && product?.match(/(?:^|\s)(\d+(?:\.\d+)?)\s*(fl\s*oz|oz)\s*$/i)
      const purchased = size ? { amount: Number(size[1]), unit: /fl/i.test(size[2]) ? 'fl_oz' as const : 'oz_mass' as const } : null
      const split = purchased && (purchased.amount !== price.amount || purchased.unit !== price.unit)
      const priorYield = split && unitCodeSchema.safeParse(price.unit).success ? {
        amount: price.amount,
        unit: unitCodeSchema.parse(price.unit),
        basis: 'estimated' as const,
        explanation: legacy?.conversionNote ?? '',
      } : undefined
      options.push({
        ...price,
        ...(priorYield ? purchased : null),
        usableYield: price.usableYield ?? priorYield,
        id: price.id ?? `legacy-${index}`,
        source: price.source ?? (valueDate(legacy?.observedAt ?? observation?.observedAt) ? 'observed' : 'imported'),
        product,
        retailer: price.retailer ?? observation?.retailer ?? undefined,
        observedDate: price.observedDate ?? valueDate(legacy?.observedAt ?? observation?.observedAt),
        productUrl: price.productUrl ?? priceUrlSchema.safeParse(legacy?.sourceUrl).data,
        promotion: price.promotion ?? (observation?.note && /sale|coupon|bogo|clipped|subscription/i.test(observation.note) ? observation.note : undefined),
      })
    }
    for (const [number, raw] of (legacy?.sourceObservations ?? []).entries()) {
      references.push({ ...observationSchema.safeParse(raw).data, id: `reference-${index}-${number}`, raw })
    }
  })
  for (const ingredient of ingredients) {
    const estimate = estimates[ingredient.displayName.toLowerCase().replace(/[^a-z0-9]+/g, ' ')]
    if (!estimate) continue
    const [amount, unit, dollars, perishable] = estimate
    for (const { id: variantId } of ingredient.variants) {
      const option: PriceOption = { ingredientId: ingredient.id, variantId, amount, unit, dollars, perishable, id: `sample-${ingredient.id}-${variantId}`, source: 'sample' }
      if (priceUsableQuantity(option, ingredient)) options.push(option)
    }
  }
  return { options, references }
}

export function priceUsableQuantity(price: LocalPrice, ingredient: CanonicalIngredient) {
  if (price.ingredientId !== ingredient.id || !ingredient.variants.some(({ id }) => id === price.variantId)) return null
  const unit = unitCodeSchema.safeParse(price.unit).data
  const quantity = price.usableYield ?? (unit ? { amount: price.amount, unit } : null)
  if (!quantity) return null
  const basis = ingredientForVariant(ingredient, price.variantId)
  try { return convertQuantity(quantity, basis.baseUnit, basis) } catch { return null }
}

export function preferredPrice(options: PriceOption[], ingredient: CanonicalIngredient, variantId: string) {
  const matches = options.filter((option) => option.ingredientId === ingredient.id && option.variantId === variantId && option.available !== false)
  const personal = matches.filter(({ source }) => source !== 'sample')
  return personal.find(({ preferred }) => preferred) ?? personal.find((option) => priceUsableQuantity(option, ingredient)) ?? personal[0] ?? matches[0]
}

export function loadLocalPrices(ingredients: CanonicalIngredient[], storage = appStorage()): LocalPrice[] {
  try {
    const { options } = readPriceBook(ingredients, storage)
    const byKey = new Map<string, PriceOption[]>()
    for (const option of options) {
      const key = priceKey(option)
      byKey.set(key, [...(byKey.get(key) ?? []), option])
    }
    return ingredients.flatMap((ingredient) => ingredient.variants.flatMap(({ id }) => {
      const price = preferredPrice(byKey.get(priceKey({ ingredientId: ingredient.id, variantId: id })) ?? [], ingredient, id)
      return price ? [price] : []
    }))
  } catch { return [] }
}

export function loadPackageOffers(ingredients: CanonicalIngredient[], storage = appStorage()): LocalPrice[] {
  try { return readPriceBook(ingredients, storage).options } catch { return [] }
}

export function savePriceOption(value: LocalPrice, storage = appStorage()) {
  const price = localPriceSchema.parse(value)
  const rows = readPriceRows(storage)
  const editId = price.id
  let edited = false
  const next = rows.map((row, index) => {
    const prior = localPriceSchema.safeParse(row).data
    if (!prior || typeof row !== 'object' || row === null) return row
    if ((prior.id ?? `legacy-${index}`) === editId && priceKey(prior) === priceKey(price)) {
      edited = true
      // Remove editor fields explicitly cleared by the user, retaining legacy provenance.
      const rest = Object.fromEntries(Object.entries(row).filter(([key]) => !Object.hasOwn(localPriceSchema.shape, key)))
      const importedBasis = !prior.id ? { importedPackage: { amount: prior.amount, unit: prior.unit, dollars: prior.dollars } } : {}
      return { ...rest, ...importedBasis, ...price, id: editId }
    }
    return price.preferred && prior.preferred && priceKey(prior) === priceKey(price) ? { ...row, preferred: false } : row
  })
  if (editId && !edited) throw new Error('This price could not be found. Reopen the price editor.')
  if (!edited) next.push({ ...price, id: `price-${crypto.randomUUID()}` })
  storage.setItem(LOCAL_PRICES_KEY, JSON.stringify(next))
}

export function pricePackagePurchase(required: { amount: number; unit: CanonicalIngredient['baseUnit'] }, ingredient: CanonicalIngredient, price: LocalPrice) {
  const usable = priceUsableQuantity(price, ingredient)
  if (!usable) throw new Error('Package yield needs review')
  const offer: Pick<PackageOffer, 'id' | 'packageQuantity' | 'usableYield' | 'totalPrice'> = {
    id: price.id ?? 'offer-local-estimate',
    packageQuantity: { amount: price.amount, unit: unitCodeSchema.safeParse(price.unit).data ?? 'item', approximate: false },
    usableYield: { ...usable, approximate: price.usableYield?.basis === 'estimated' },
    totalPrice: price.dollars,
  }
  const purchase = calculatePackagePurchase(required, ingredient, offer)
  return { ...purchase, packagePurchased: { amount: purchase.packages * price.amount, unit: price.unit } }
}

export function createBasketPricer(ingredients: CanonicalIngredient[], prices: LocalPrice[], config: {
  costPriority?: PackagePriority; recipes?: readonly RecipeV3[]; choices?: PackageChoice
} = {}) {
  const catalog = new Map(ingredients.map((ingredient) => [ingredient.id, ingredient]))
  const offers = new Map<string, LocalPrice[]>()
  for (const price of prices) {
    if (price.available === false) continue
    const key = priceKey(price)
    const list = offers.get(key)
    if (list) list.push(price)
    else offers.set(key, [price])
  }
  const frequency = packageFrequency(config.recipes)
  const cache = new Map<string, ReturnType<typeof selectPackages>>()
  return (demand: BatchGroceryDemand) => {
    let beforePantry = 0
    let checkout = 0
    const checkoutBySource = { observed: 0, sample: 0, imported: 0 }
    let proportionalCost = 0
    let priced = 0
    let perishableRemainderValue = 0
    let unpriced = 0
    const unknownItems: { name: string; variant: string; reason: string; kind: 'quantity' | 'price'; ingredientId: string; variantId: string }[] = []
    const leftovers: { name: string; amount: number; unit: UnitCode; perishable: boolean }[] = []
    const packages = new Map<string, { packages: number; packageAmount: number; packageUnit: LocalPrice['unit']; usablePurchased: { amount: number; unit: UnitCode }; estimatedCheckoutCost: number; estimatedConsumptionCost: number; unused: { amount: number; unit: UnitCode } }>()
    const selections = new Map<string, { chosen: ShoppingOption; recommended: ShoppingOption; alternatives: ShoppingOption[]; uses: number }>()
    for (const line of demand.lines) {
      const key = `${line.canonicalIngredientId}:${line.variantId}`
      const available = offers.get(key) ?? []
      const ingredient = catalog.get(line.canonicalIngredientId)
      const issue = { name: line.name, variant: line.variant, ingredientId: line.canonicalIngredientId, variantId: line.variantId }
      if (line.total === null || line.pantry.toBuy === null) {
        unpriced++
        unknownItems.push({ ...issue, kind: 'quantity', reason: 'Quantity needs review' })
        continue
      }
      if (!available.length || !ingredient) {
        if (line.pantry.toBuy > 0) {
          unpriced++
          unknownItems.push({ ...issue, kind: 'price', reason: 'Package price missing' })
        }
        continue
      }
      try {
        const usable = available.flatMap((offer) => {
          const yieldQuantity = priceUsableQuantity(offer, ingredient)
          if (!yieldQuantity) return []
          try { return [{ offer, usableUnit: line.unit, usablePerPackage: convertQuantity(yieldQuantity, line.unit, ingredient).amount }] }
          catch { return [] }
        })
        const real = usable.filter(({ offer }) => offer.source !== 'sample')
        const candidates = available.some(({ source }) => source !== 'sample') ? real : usable
        if (!candidates.length) throw new Error('Package yield needs review')
        const uses = frequency.get(key) ?? 0
        const pick = (amount: number, chosen?: string) => {
          const cacheKey = JSON.stringify([key, line.unit, amount, chosen])
          let value = cache.get(cacheKey)
          if (!value) {
            value = selectPackages(amount, candidates, config.costPriority ?? 'balanced', uses, chosen)
            if (cache.size < 1000) cache.set(cacheKey, value)
          }
          return value
        }
        const gross = pick(line.total, config.choices?.[key]).chosen
        const selection = pick(line.pantry.toBuy, config.choices?.[key])
        const net = selection.chosen
        priced++
        beforePantry += gross?.checkout ?? 0
        if (!net || !selection.recommended) continue
        const first = net.parts[0].offer
        const ratio = line.pantry.toBuy / net.usable
        const consumption = net.checkout * ratio
        const perishable = net.parts.some(({ offer }) => offer.perishable)
        const units = { amount: net.usable, unit: line.unit }
        packages.set(key, { packages: net.parts.reduce((sum, part) => sum + part.packages, 0), packageAmount: first.amount, packageUnit: first.unit,
          usablePurchased: units, estimatedCheckoutCost: net.checkout, estimatedConsumptionCost: consumption, unused: { ...units, amount: net.surplus } })
        selections.set(key, { chosen: net, recommended: selection.recommended, alternatives: selection.alternatives, uses })
        proportionalCost += consumption
        checkout += net.checkout
        for (const { offer, packages } of net.parts) {
          checkoutBySource[offer.source ?? 'imported'] += offer.dollars * packages
          if (offer.perishable) perishableRemainderValue += offer.dollars * packages * (1 - ratio)
        }
        const unused = net.surplus
        if (unused > 0.0001) {
          leftovers.push({ name: line.name, amount: unused, unit: line.unit, perishable })
        }
      } catch {
        if (line.pantry.toBuy > 0) {
          unpriced++
          unknownItems.push({ ...issue, kind: 'quantity', reason: 'Package yield needs review' })
        }
      }
    }
    const unknownQuantities = new Set([
      ...demand.lines.filter(({ unresolved }) => unresolved).map((line) => `${line.canonicalIngredientId}:${line.variantId}`),
      ...unknownItems.filter(({ kind }) => kind === 'quantity').map((item) => `${item.ingredientId}:${item.variantId}`),
    ]).size
    const missingPrices = unknownItems.filter(({ kind }) => kind === 'price').length
    return { beforePantry, checkout, checkoutBySource, proportionalCost, priced, unpriced, unknownItems, unknownQuantities, missingPrices, packages, selections, leftovers, perishableRemainderValue }
  }
}
