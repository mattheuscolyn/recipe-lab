import { planningRequestSchema, type PlanningRequest } from './generatorV3'
import type { WeekDraft } from './weekGeneratorV3'
import type { PantryAvailability } from './planningGroceryV3'
import type { RecipeV3 } from './recipeV3'
import type { AcceptedWeekPlan } from './weekDraftAcceptanceV3'

export type SavedWeekEdit = {
  date: string
  meal: 'breakfast' | 'lunch' | 'dinner'
  action: 'portions' | 'skip' | 'restore' | 'try-another' | 'lock' | 'select'
  portions?: number
  recipeId?: string
}

export function pinOtherMealChoices(request: PlanningRequest, draft: WeekDraft, targetId: string): PlanningRequest {
  const pinned = structuredClone(request)
  const revisions = new Set(pinned.recipeSnapshot.map(({ identity }) => identity.revisionId))
  for (const meal of draft.meals) {
    if (meal.mealRequirementId === targetId || meal.status !== 'planned' || !meal.recipeId || !meal.recipeRevisionId || !revisions.has(meal.recipeRevisionId)) continue
    const requirement = pinned.mealRequirements.find(({ mealRequirementId }) => mealRequirementId === meal.mealRequirementId)
    if (!requirement || requirement.status === 'skipped' || requirement.lock.locked) continue
    requirement.lock = { locked: true, reason: 'Keep the existing choice during this edit.' }
    pinned.lockedChoices.push({ mealRequirementId: meal.mealRequirementId, recipeId: meal.recipeId, recipeRevisionId: meal.recipeRevisionId })
  }
  return planningRequestSchema.parse(pinned)
}

export function preservedOtherMeals(previous: WeekDraft, updated: WeekDraft, targetId: string) {
  return previous.meals.filter((meal) => meal.mealRequirementId !== targetId && meal.status === 'planned').every((meal) => {
    const next = updated.meals.find(({ mealRequirementId }) => mealRequirementId === meal.mealRequirementId)
    return next?.recipeId === meal.recipeId && next?.recipeRevisionId === meal.recipeRevisionId && next?.requestedPortions === meal.requestedPortions
  })
}

export function requestSavedWeekEdit(plan: AcceptedWeekPlan, edit: SavedWeekEdit, pantry: PantryAvailability[], recipes: RecipeV3[], assessments: PlanningRequest['serviceAssessments'] = []) {
  const request = structuredClone(plan.request)
  const target = request.mealRequirements.find(({ date, meal }) => date === edit.date && meal === edit.meal)
  if (!target) throw new Error('This meal is outside the saved plan.')
  const id = target.mealRequirementId
  const meal = plan.draft.meals.find(({ mealRequirementId }) => mealRequirementId === id)
  const locked = target.lock.locked
  if (locked && edit.action !== 'lock') throw new Error('Unlock this meal before changing it.')
  if (edit.action === 'lock' && !meal?.recipeId) throw new Error('Choose a recipe before locking this meal.')
  const unlockMealRequirementId = edit.action === 'lock' && locked ? id : undefined
  const temporarilyLocked = edit.action === 'select' || (edit.action === 'portions' && Boolean(meal?.recipeId))
  const shouldLock = !locked && (edit.action === 'lock' || temporarilyLocked)
  const snapshotIds = new Set(request.recipeSnapshot.map(({ identity }) => identity.recipeId))
  const added = recipes.filter(({ identity }) => !snapshotIds.has(identity.recipeId))
  request.recipeSnapshot.push(...added)
  request.serviceAssessments.push(...assessments.filter(({ recipeId, recipeRevisionId }) => added.some(({ identity }) => identity.recipeId === recipeId && identity.revisionId === recipeRevisionId)))
  request.pantry = pantry
  request.lockedChoices = request.lockedChoices.filter(({ mealRequirementId }) => mealRequirementId !== id)
  if (edit.action === 'select') {
    const recipe = request.recipeSnapshot.find(({ identity }) => identity.recipeId === edit.recipeId)
    if (!recipe) throw new Error('This recipe is unavailable.')
    request.lockedChoices.push({ mealRequirementId: id, recipeId: recipe.identity.recipeId, recipeRevisionId: recipe.identity.revisionId })
  } else if (shouldLock && meal?.recipeId && meal.recipeRevisionId) {
    request.lockedChoices.push({ mealRequirementId: id, recipeId: meal.recipeId, recipeRevisionId: meal.recipeRevisionId })
  }
  target.lock = { locked: shouldLock, reason: shouldLock ? 'Selected in the saved calendar.' : null }
  target.status = edit.action === 'skip' ? 'skipped' : 'unplanned'
  target.requestedPortions = edit.action === 'skip' ? 0 : edit.portions ?? (target.requestedPortions || (target.meal === 'lunch' ? 1 : 2))
  if (edit.action === 'try-another' && meal?.recipeId) {
    target.constraints.avoidRecipeIds = [...new Set([...target.constraints.avoidRecipeIds, meal.recipeId])]
  }
  const generationRequest = planningRequestSchema.parse(request)
  if (temporarilyLocked) {
    target.lock = { locked: false, reason: null }
    request.lockedChoices = request.lockedChoices.filter(({ mealRequirementId }) => mealRequirementId !== id)
  }
  return { generationRequest, request: planningRequestSchema.parse(request), targetId: id, unlockMealRequirementId }
}
