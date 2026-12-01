import { expect, it } from 'vitest'
import { libraryIngredients } from '../data/ingredientCatalog'
import { isSelectableIngredient, suspiciousIngredientName } from './ingredientNames'
import { normalizeActiveRecipeIngredients } from './ingredientNormalization'
import { buildPersonalRecipeRevision, type PersonalRecipeInput } from './personalRecipesV3'
import { buildBatchGroceryDemand } from './planningGroceryV3'
import { parseRecipeSource } from './recipeUrlImport'
import type { Batch } from './planningV3'

it('normalizes supported recipe source facts and keeps ambiguous ranges out of ingredient names', () => {
  const { ingredients } = parseRecipeSource(JSON.stringify({
    '@type': 'Recipe', recipeIngredient: ['2 tsp finely chopped garlic', '2 cloves garlic, thinly sliced', '2 scallions, chopped', '–12 cloves of garlic, chopped', '1 tbsp low-sodium soy sauce', '6 oz silken tofu'],
  }), libraryIngredients)
  expect(ingredients[0]).toMatchObject({ ingredientId: 'ingredient-garlic', variantId: 'variant-garlic-fresh-volume', amount: 2, unit: 'tsp', preparation: 'finely chopped', originalText: '2 tsp finely chopped garlic' })
  expect(ingredients[1]).toMatchObject({ variantId: 'variant-garlic-fresh-clove', unit: 'clove', preparation: 'thinly sliced' })
  expect(ingredients[2]).toMatchObject({ ingredientId: 'ingredient-green-onion', amount: 2, preparation: 'chopped' })
  expect(ingredients[3]).toMatchObject({ ingredientId: '', amount: null })
  expect(ingredients[4]).toMatchObject({ variantId: 'variant-soy-sauce-low-sodium', amount: 1 })
  expect(ingredients[5]).toMatchObject({ variantId: 'variant-tofu-silken', amount: 6 })
  expect(suspiciousIngredientName('–2 green onions')).toBe(true)
  expect(suspiciousIngredientName('Black beans (15 oz can)')).toBe(true)
  expect(suspiciousIngredientName('Five-spice powder')).toBe(false)
  expect(libraryIngredients.filter(isSelectableIngredient).some(({ id }) => id.startsWith('ingredient-bulk-'))).toBe(false)
})

it('consolidates compatible garlic and scallion lines without altering recipe units or history', () => {
  const legacy = { id: 'ingredient-private-scallion-fixture', displayName: 'Scallions', aliases: [], baseUnit: 'item' as const, variants: [{ id: 'variant-private-scallion-fixture', label: 'Fresh', form: 'fresh' }] }
  const catalog = [...libraryIngredients, legacy]
  function record(suffix: string, old = false) {
    const id = `10000000-0000-4000-8000-00000000000${suffix}`
    const ingredient = { ingredientId: 'ingredient-garlic', variantId: 'variant-garlic-fresh-volume', amount: 2, unit: 'tsp' as const, optional: false, originalText: '2 tsp garlic, finely chopped' }
    const input: PersonalRecipeInput = {
      personalRecipeId: id, revision: 1, title: `Fixture ${suffix}`, description: 'Recipe normalization fixture.', sourceUrl: null, notes: '', storageNotes: '', emoji: '🍽️',
      activeMinutes: 5, totalMinutes: 10, servings: 2, mealRoles: ['dinner'], authorshipConfirmed: true, authorshipStatement: 'Personal fixture for normalization tests.',
      freshUseReviewed: true, createdAt: '2026-11-30T20:00:00.000Z', updatedAt: '2026-11-30T20:00:00.000Z',
      ingredients: [ingredient, { ingredientId: old ? legacy.id : 'ingredient-green-onion', variantId: old ? legacy.variants[0].id : 'variant-green-onion-default', amount: 2, unit: 'item', optional: false, originalText: '2 scallions, chopped' }],
    }
    const recipe = buildPersonalRecipeRevision(input, catalog)
    return { personalRecipeId: id, activeRevisionId: recipe.identity.revisionId, revisions: [{ input, recipe }] }
  }
  const original = { schemaVersion: 1 as const, customIngredients: [legacy], recipes: [record('1', true), record('2')] }
  const mapping = new Map([[`${legacy.id}:${legacy.variants[0].id}`, { ingredientId: 'ingredient-green-onion', variantId: 'variant-green-onion-default' }]])
  const args = { library: original, catalog, mapping, now: '2026-12-01T20:00:00.000Z' }
  const next = normalizeActiveRecipeIngredients(args)
  expect(next.recipes[0].revisions[0]).toEqual(original.recipes[0].revisions[0])
  expect(normalizeActiveRecipeIngredients({ ...args, library: next })).toEqual(next)
  const recipes = next.recipes.map(({ revisions }) => revisions.at(-1)!.recipe)
  const demand = buildBatchGroceryDemand({ recipes, ingredients: catalog, scope: 'outstanding', batches: recipes.map(({ identity }, index) => ({
    batchId: `batch-test-${index}`, recipeId: identity.recipeId, recipeRevisionId: identity.revisionId, state: 'planned', multiplier: index + 1,
  } as Batch)) })
  expect(demand.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ canonicalIngredientId: 'ingredient-garlic', total: 6, unit: 'tsp' }),
    expect.objectContaining({ canonicalIngredientId: 'ingredient-green-onion', total: 6, unit: 'item' }),
  ]))
  expect(demand.uncertainties).toEqual([])
})
