import type { CanonicalIngredient } from './catalog'
import { splitIngredientPreparation } from './ingredientNames'
import { parseIngredientLine } from './ingredientLine.mjs'
import { personalRecipeLibrarySchema, type PersonalRecipeLibrary } from './personalRecipesV3'
import { convertQuantity, ingredientForVariant, type Quantity } from './units'

export type IngredientReference = { ingredientId: string; variantId: string }
export type IngredientMapping = ReadonlyMap<string, IngredientReference>
export const ingredientReferenceKey = ({ ingredientId, variantId }: IngredientReference) => `${ingredientId}:${variantId}`

export function mappedIngredientReference(reference: IngredientReference, mapping: IngredientMapping) {
  return mapping.get(ingredientReferenceKey(reference)) ?? reference
}

export function normalizeActiveRecipeIngredients({
  library, catalog, mapping, now,
}: {
  library: PersonalRecipeLibrary
  catalog: CanonicalIngredient[]
  mapping: IngredientMapping
  now: string
}) {
  const definitions = new Map(catalog.map((item) => [item.id, item]))
  function resolve(old: IngredientReference, quantity?: Quantity | null) {
    const target = mappedIngredientReference(old, mapping)
    const definition = definitions.get(target.ingredientId)
    if (!definition?.variants.some(({ id }) => id === target.variantId)) throw new Error(`Unresolved ingredient or variant: ${ingredientReferenceKey(target)}`)
    if (quantity) {
      const basis = ingredientForVariant(definition, target.variantId)
      convertQuantity(quantity, basis.baseUnit, basis)
    }
    return target
  }
  const recipes = library.recipes.map((entry) => {
    const active = entry.revisions.find(({ recipe }) => recipe.identity.revisionId === entry.activeRevisionId)!
    const next = structuredClone(active)
    next.recipe.requirements.forEach((line, index) => {
      const qty = line.selectedPlanningQuantity
      const ref = resolve({ ingredientId: line.canonicalIngredientId, variantId: line.variantId }, qty?.amount == null ? null : { amount: qty.amount, unit: qty.unit })
      line.canonicalIngredientId = ref.ingredientId
      line.variantId = ref.variantId
      line.preparation ??= splitIngredientPreparation(parseIngredientLine(line.originalText).name).preparation?.slice(0, 160) ?? null
      for (const alternative of line.alternatives) {
        const amount = alternative.quantity?.amount
        const replacement = resolve({ ingredientId: alternative.canonicalIngredientId, variantId: alternative.variantId }, amount == null ? null : { amount, unit: alternative.quantity!.unit })
        alternative.canonicalIngredientId = replacement.ingredientId
        alternative.variantId = replacement.variantId
      }
      const input = next.input.ingredients[index]
      if (input) {
        Object.assign(input, ref)
        if (line.preparation) input.preparation = line.preparation
      }
    })
    if (JSON.stringify(next) === JSON.stringify(active)) return entry
    next.input.revision = Math.max(...entry.revisions.map(({ input }) => input.revision)) + 1
    next.input.updatedAt = now
    next.recipe.identity.revisionId = `revision-personal-${entry.personalRecipeId.slice(0, 8)}-r${next.input.revision}`
    return { ...entry, activeRevisionId: next.recipe.identity.revisionId, revisions: [...entry.revisions, next] }
  })
  return personalRecipeLibrarySchema.parse({ ...library, recipes })
}
