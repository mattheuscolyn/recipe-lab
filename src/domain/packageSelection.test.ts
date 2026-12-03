import { describe, expect, it } from 'vitest'
import { libraryIngredients } from '../data/ingredientCatalog'
import { createBasketPricer, type LocalPrice } from './basketPricing'
import { convertShoppingQuantity, purchaseVariant, selectPackages } from './packageSelection'
import { buildBatchGroceryDemand, type BatchGroceryDemand } from './planningGroceryV3'
import { buildPersonalRecipeRevision } from './personalRecipesV3'
import { planCookingBatch } from './planningV3'
import type { CanonicalIngredient } from './catalog'

const tofu = libraryIngredients.find(({ id }) => id === 'ingredient-tofu')!
const makeOffer = (id: string, amount: number, dollars: number, perishable = false): LocalPrice => ({
  id, ingredientId: tofu.id, variantId: 'variant-tofu-silken', amount, dollars, unit: 'oz_mass', perishable, source: 'observed',
})
const candidate = (offer: LocalPrice) => ({ offer, usablePerPackage: offer.amount, usableUnit: 'oz_mass' as const })
const itemKey = 'ingredient-tofu:variant-tofu-silken'
const demand = (total: number, pantry: number): BatchGroceryDemand => ({
  scope: 'outstanding', uncertainties: [],
  lines: [{
    canonicalIngredientId: tofu.id, variantId: 'variant-tofu-silken', name: 'Tofu', variant: 'Silken',
    total, knownSubtotal: total, unit: 'oz_mass', contributions: [], uncertainties: [], unresolved: false, optional: false,
    pantry: { applied: pantry, toBuy: total - pantry, knownToBuy: total - pantry, matchedAvailabilityIds: [], checkAvailabilityIds: [] },
  }],
})

describe('whole-package checkout', () => {
  it('mixes two sizes and compares against single-size purchases after pantry deductions', () => {
    const small = makeOffer('small', 6, 4)
    const large = makeOffer('large', 10, 6)
    const compute = createBasketPricer([tofu], [small, large])
    const basket = compute(demand(22, 6))
    expect(basket.beforePantry).toBe(14)
    expect(basket.checkout).toBe(10)
    expect(basket.selections.get(itemKey)?.chosen.parts.map(({ offer, packages }) => [offer.id, packages])).toEqual([['small', 1], ['large', 1]])
    const alternative = basket.selections.get(itemKey)!.alternatives.find(({ parts }) => parts.length === 1 && parts[0].offer.id === 'large')!
    expect(createBasketPricer([tofu], [small, large], { choices: { [itemKey]: alternative.id } })(demand(22, 6)).checkout).toBe(12)
    expect(compute(demand(10, 10)).checkout).toBe(0)
  })

  it('excludes unavailable and incompatible offers and retains conversion warnings', () => {
    const bad = { ...makeOffer('unknown yield', 1, 1), unit: 'bunch' as const }
    const unavailable = { ...makeOffer('sold out', 32, 1), available: false }
    expect(createBasketPricer([tofu], [bad, unavailable])(demand(12, 0))).toMatchObject({ checkout: 0, missingPrices: 0, unknownQuantities: 1 })
    const good = makeOffer('in stock', 14, 3)
    expect(createBasketPricer([tofu], [bad, unavailable, good])(demand(15, 0))).toMatchObject({ checkout: 6, unpriced: 0 })
  })

  it('allows modest reuse and avoids buying an unnecessarily large perishable package', () => {
    const small = candidate(makeOffer('small', 10, 5))
    const larger = candidate(makeOffer('larger', 18, 5.18))
    expect(selectPackages(10, [small, larger], 'low', 9).chosen?.parts[0].offer.id).toBe('larger')
    expect(selectPackages(10, [small, larger], 'high', 9).chosen?.parts[0].offer.id).toBe('small')
    expect(selectPackages(10, [small, larger], 'low', 0).chosen?.parts[0].offer.id).toBe('small')
    const cold = candidate(makeOffer('cold', 18, 4.90, true))
    expect(selectPackages(10, [small, cold], 'balanced', 9).chosen?.parts[0].offer.id).toBe('small')
  })

  it('shares explicitly compatible measurement forms without inventing other densities', () => {
    expect(purchaseVariant('ingredient-rice-vinegar', 'variant-rice-vinegar-default')).toBe('variant-rice-vinegar-unseasoned')
    expect(purchaseVariant('ingredient-soy-sauce', 'variant-soy-sauce-default')).toBe('variant-soy-sauce-default')
    expect(purchaseVariant('ingredient-private-orzo', 'variant-private-orzo')).toBe('variant-private-orzo-weight')
    expect(convertShoppingQuantity({ amount: 1 / 3, unit: 'cup' }, 'g', 'ingredient-private-orzo')).toMatchObject({ amount: 56, approximate: true })
    expect(() => convertShoppingQuantity({ amount: 1 / 3, unit: 'cup' }, 'g', 'ingredient-tofu')).toThrow()
  })

  it('combines dry orzo measured by weight and volume into one shopping line and credits its pantry lot once', () => {
    const grain: CanonicalIngredient = {
      id: 'ingredient-private-orzo', displayName: 'Dry orzo', aliases: [], baseUnit: 'cup',
      variants: [
        { id: 'variant-private-orzo', label: 'Dry volume', form: 'dry', recipeUnit: 'cup' },
        { id: 'variant-private-orzo-weight', label: 'Dry weight', form: 'dry', recipeUnit: 'g' },
      ],
    }
    const now = '2026-12-01T08:00:00.000Z'
    const recipes = grain.variants.map((variant, index) => buildPersonalRecipeRevision({
      personalRecipeId: `90000000-0000-4000-8000-00000000000${index}`, revision: 1, title: `Orzo test ${index}`, description: 'Test quantities.', sourceUrl: null,
      notes: '', storageNotes: '', emoji: '🍽️', servings: 2, activeMinutes: 10, totalMinutes: 12, mealRoles: ['dinner'],
      ingredients: [{ ingredientId: grain.id, variantId: variant.id, amount: index ? 112 : 2 / 3, unit: index ? 'g' : 'cup', optional: false }],
      authorshipConfirmed: true, authorshipStatement: 'Household recipe for controlled testing.', freshUseReviewed: true, createdAt: now, updatedAt: now,
    }, [grain]))
    const batches = recipes.map((recipe, index) => planCookingBatch(recipe, { batchId: `batch-orzo-test-${index}`, groceryDemandId: `grocery-demand-orzo-test-${index}`, multiplier: 1 }))
    const demand = buildBatchGroceryDemand({ ingredients: [grain], recipes, batches, scope: 'outstanding',
      pantry: [{ canonicalIngredientId: grain.id, variantId: grain.variants[0].id, availabilityId: 'availability-orzo', confidence: 'confirmed-measured', quantity: { amount: 1 / 3, unit: 'cup' } }],
    })
    expect(demand.lines).toHaveLength(1)
    expect(demand.lines[0]).toMatchObject({ variantId: grain.variants[1].id, unit: 'g', total: 224, pantry: { applied: 56, toBuy: 168 } })
    expect(demand.lines[0].contributions).toHaveLength(2)
    const offers = [
      { ...makeOffer('100g', 100, 2), ingredientId: grain.id, variantId: grain.variants[1].id, unit: 'g' as const },
      { ...makeOffer('200g', 200, 3), ingredientId: grain.id, variantId: grain.variants[1].id, unit: 'g' as const },
    ]
    expect(createBasketPricer([grain], offers)(demand)).toMatchObject({ checkout: 3, missingPrices: 0 })
  })
})
