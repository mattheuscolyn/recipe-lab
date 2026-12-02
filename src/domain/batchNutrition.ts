import type { RecipeV3 } from './recipeV3'
import type { WeekDraft } from './weekGeneratorV3'
import type { PersonalDataV3 } from './personalDataV3'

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

export function estimateMealCalories(recipe: RecipeV3 | null | undefined, meal: WeekDraft['meals'][number], draft: WeekDraft, personal?: PersonalDataV3) {
  if (meal.status !== 'planned' || recipe?.identity.revisionId !== meal.recipeRevisionId) return null
  if (recipe.output.planningGuidance.inferredBatchBasis) {
    const allocation = draft.allocations.find(({ allocationId }) => allocationId === meal.allocationId)
    if (!allocation) return null
    const { source } = allocation
    const batch = source.kind === 'planned-batch'
      ? draft.batches.find(({ batchId }) => batchId === source.batchId)
      : personal?.batches.find(({ batchId }) => batchId === personal.preparedFoodLots.find(
        ({ preparedFoodLotId }) => preparedFoodLotId === source.preparedFoodLotId)?.batchId)
    if (!batch) return null
    const kcal = estimateBatchNutrition(recipe, batch.multiplier, (batch.actualOutput ?? batch.plannedOutput).amount)?.perPortion[0]
    return kcal == null ? null : { kcal: kcal * allocation.amount.amount, inferred: true }
  }
  const value = recipe.nutrition.caloriesKcal.value
  const servings = recipe.output.planningGuidance.sourceServingsPerMealPortion?.value
  return value != null && servings && recipe.nutrition.basis === 'source-serving'
    ? { kcal: value * servings * meal.requestedPortions, inferred: false } : null
}
