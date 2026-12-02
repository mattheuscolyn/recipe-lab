import type { RecipeV3 } from './recipeV3'

export function estimateBatchNutrition(recipe: RecipeV3, multiplier: number, portionsProduced: number) {
  const basis = recipe.output.planningGuidance.inferredBatchBasis
  if (recipe.nutrition.basis !== 'source-serving' || !basis || !Number.isFinite(multiplier) ||
    multiplier <= 0 || !Number.isFinite(portionsProduced) || portionsProduced <= 0) return null
  const { caloriesKcal, macros } = recipe.nutrition
  const publisher = [caloriesKcal, macros.proteinG, macros.carbohydrateG, macros.fatG, macros.fiberG]
  const originalBatch = publisher.map(({ value }) => value === null ? null : value * basis.servings)
  const scaledBatch = originalBatch.map((value) => value === null ? null : value * multiplier)
  const perPortion = scaledBatch.map((value) => value === null ? null : value / portionsProduced)
  return { originalBatch, scaledBatch, perPortion }
}
