import { beforeEach, describe, expect, it } from 'vitest'
import { createBasketPricer, LOCAL_PRICES_KEY, loadLocalPrices, pricePackagePurchase, priceUsableQuantity, readPriceBook, savePriceOption } from './basketPricing'
import type { CanonicalIngredient } from './catalog'
import { removeIngredientDefinition, saveIngredientDefinition } from './ingredientManagement'
import { exportHousehold, reviewHouseholdImport } from './householdTransfer'
import { inspectPersonalRecipeLibrary, personalIngredientCatalog } from './personalRecipesV3'
import type { BatchGroceryDemand } from './planningGroceryV3'

const ingredient: CanonicalIngredient = {
  id: 'ingredient-stock', displayName: 'Test stock', aliases: ['Test broth'], baseUnit: 'cup',
  variants: [{ id: 'variant-stock-plain', label: 'Plain', form: 'liquid' }],
}
const identity = { ingredientId: ingredient.id, variantId: ingredient.variants[0].id }
const prices = () => readPriceBook([ingredient], window.localStorage).options
const price = { ...identity, amount: 25, unit: 'oz_mass', dollars: 6, perishable: false } as const

beforeEach(() => window.localStorage.clear())

describe('account ingredient definitions', () => {
  it('saves private overrides and retains ingredient and variant IDs when renamed', () => {
    saveIngredientDefinition(window.localStorage, [ingredient], { ...ingredient, displayName: 'Family soup stock' })
    const catalog = personalIngredientCatalog(inspectPersonalRecipeLibrary(window.localStorage).library!, [ingredient])
    expect(catalog).toEqual([{ ...ingredient, displayName: 'Family soup stock' }])
    expect(ingredient.displayName).toBe('Test stock')
    expect(() => saveIngredientDefinition(window.localStorage, [ingredient], {
      ...ingredient, id: 'ingredient-duplicate', displayName: 'TEST—BROTH', aliases: [],
    })).toThrow(/matches Family soup stock/)
  })

  it('blocks incompatible units and removal when a historical or existing record references the ID', () => {
    const storage = window.localStorage
    saveIngredientDefinition(storage, [], ingredient)
    storage.setItem('recipe-lab.weekly-operations.v1', JSON.stringify({ pantry: [{ canonicalIngredientId: identity.ingredientId, variantId: identity.variantId }] }))
    expect(() => saveIngredientDefinition(storage, [], { ...ingredient, baseUnit: 'oz_mass' })).toThrow(/Pantry, shopping, or cooking history/)
    expect(() => saveIngredientDefinition(storage, [], { ...ingredient, variants: [{ id: 'variant-new', label: 'New', form: 'dry' }] })).toThrow(/keep the removed form/i)
    expect(() => removeIngredientDefinition(storage, [], ingredient.id)).toThrow(/before deleting/)
    expect(saveIngredientDefinition(storage, [], { ...ingredient, baseUnit: 'ml' }).customIngredients[0].baseUnit).toBe('ml')
    storage.removeItem('recipe-lab.weekly-operations.v1')
    expect(removeIngredientDefinition(storage, [], ingredient.id).customIngredients).toEqual([])
  })
})

describe('account package pricing', () => {
  it('retains imported facts and unmatched observations and keeps an imported yield distinct from the package', () => {
    const storage = window.localStorage
    const historical = {
      ...price, unit: 'cup', amount: 3, sourceProduct: 'Test stock 25 oz', conversionNote: 'Six half-cup servings per jar.',
      sourceUrl: 'https://example.com/stock', observedAt: '2026-11-30', sourceObservations: [{ product: 'Coupon stock', dollars: 2, unit: 'bag', selected: false }],
    }
    const unmatched = { ...price, ingredientId: 'ingredient-unknown', sourceProduct: 'Unmatched stock' }
    storage.setItem(LOCAL_PRICES_KEY, JSON.stringify([historical, unmatched]))
    expect(prices()[0]).toMatchObject({ amount: 25, unit: 'oz_mass', usableYield: { amount: 3, unit: 'cup', basis: 'estimated' }, source: 'observed', observedDate: '2026-11-30' })
    expect(readPriceBook([ingredient], storage).references.map(({ product }) => product)).toEqual(['Coupon stock', 'Unmatched stock'])
    savePriceOption({ ...prices()[0], dollars: 7 }, storage)
    const [saved, retained] = JSON.parse(storage.getItem(LOCAL_PRICES_KEY)!)
    expect(saved).toMatchObject({
      dollars: 7, sourceProduct: historical.sourceProduct, conversionNote: historical.conversionNote,
      sourceUrl: historical.sourceUrl, observedAt: historical.observedAt, sourceObservations: historical.sourceObservations,
    })
    expect(retained).toEqual(unmatched)
    const backup = exportHousehold(storage, '2026-12-01T00:00:00.000Z')
    expect(reviewHouseholdImport(storage, backup).backup.records[LOCAL_PRICES_KEY]).toBe(storage.getItem(LOCAL_PRICES_KEY))
  })

  it('uses only the preferred package and its yield for rounded checkout and proportional cost', () => {
    const storage = window.localStorage
    savePriceOption({ ...price, unit: 'fl_oz', amount: 8, dollars: 2, preferred: true }, storage)
    savePriceOption({ ...price, preferred: true, promotion: 'BOGO with coupon', usableYield: { amount: 3, unit: 'cup', basis: 'label-reported', explanation: 'Six half-cup servings on the label.' } }, storage)
    expect(prices().map(({ preferred }) => preferred)).toEqual([false, true])
    const selected = loadLocalPrices([ingredient], storage)
    expect(selected).toHaveLength(1)
    expect(pricePackagePurchase({ amount: 4, unit: 'cup' }, ingredient, selected[0])).toMatchObject({
      packages: 2, packagePurchased: { amount: 50, unit: 'oz_mass' }, usablePurchased: { amount: 6, unit: 'cup' },
      estimatedCheckoutCost: 12, estimatedConsumptionCost: 8,
    })
    const demand: BatchGroceryDemand = { scope: 'outstanding', uncertainties: [], lines: [{
      canonicalIngredientId: identity.ingredientId, variantId: identity.variantId, name: 'Test stock', variant: 'Plain', unit: 'cup',
      total: 4, optional: false, unresolved: false, knownSubtotal: 4, contributions: [], uncertainties: [],
      pantry: { applied: 2, toBuy: 2, knownToBuy: 2, matchedAvailabilityIds: [], checkAvailabilityIds: [] },
    }] }
    expect(createBasketPricer([ingredient], selected)(demand)).toMatchObject({ beforePantry: 12, checkout: 6, proportionalCost: 4, priced: 1 })
  })

  it('saves unresolved options without guessing weight, volume, or package yields', () => {
    const storage = window.localStorage
    expect(priceUsableQuantity(price, ingredient)).toBeNull()
    expect(priceUsableQuantity({ ...price, unit: 'fl_oz', amount: 8 }, ingredient)?.amount).toBeCloseTo(1)
    savePriceOption({ ...price, unit: 'bag', amount: 1, preferred: true }, storage)
    expect(prices()[0]).toMatchObject({ unit: 'bag', dollars: 6, preferred: true })
    expect(() => pricePackagePurchase({ amount: 1, unit: 'cup' }, ingredient, prices()[0])).toThrow(/yield needs review/i)
    const byCount = { ...ingredient, baseUnit: 'item' as const }
    const bunch = { ...price, amount: 1, unit: 'bunch' as const, usableYield: { amount: 5, unit: 'item' as const, basis: 'estimated' as const, explanation: 'Observed about five stalks.' } }
    expect(priceUsableQuantity(bunch, { ...byCount, id: 'ingredient-other' })).toBeNull()
    expect(pricePackagePurchase({ amount: 6, unit: 'item' }, byCount, bunch)).toMatchObject({ packages: 2, packagePurchased: { amount: 2, unit: 'bunch' }, usablePurchased: { amount: 10, unit: 'item' } })
  })
})
