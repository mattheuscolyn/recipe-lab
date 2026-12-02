import type { CandidateFeasibility, GeneratorCandidate, PlanningRequest } from './generatorV3'
import { cookingEffortScale, createCandidateFeasibilityEvaluator, generatorCandidateSchema } from './generatorV3'
import type { RecipeV3 } from './recipeV3'
import { multiplierAllowed } from './planningV3'

export type CandidateRoutePattern = 'fresh' | 'dedicated-prep' | 'prior-meal-leftovers'

export type EnumeratedCandidateRoute = {
  routeId: string
  pattern: CandidateRoutePattern
  candidate: GeneratorCandidate
  feasibility: CandidateFeasibility
}

export type CandidateEnumerationOptions = {
  maxStoredMealsPerBatch?: number
  maxPrepWindowsPerRoute?: number
  maxRoutes?: number
}

const DEFAULTS = {
  maxStoredMealsPerBatch: 4,
  maxPrepWindowsPerRoute: 3,
  maxRoutes: 2_000,
}

const sanitize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

function reviewedMinutes(recipe: RecipeV3): number | null {
  const fact = recipe.effort.totalMinutes
  return typeof fact.value === 'number' && ['reported', 'reviewed'].includes(fact.confidence) && fact.evidenceIds.length ? fact.value : null
}

function ingredientSelections(recipe: RecipeV3): GeneratorCandidate['ingredientSelections'] {
  const selections: GeneratorCandidate['ingredientSelections'] = []
  for (const requirement of recipe.requirements) {
    if (requirement.optional) selections.push({ requirementId: requirement.requirementId, selection: 'excluded-optional', alternativeId: null })
    else if (requirement.alternatives.length) selections.push({ requirementId: requirement.requirementId, selection: 'primary', alternativeId: null })
  }
  return selections
}

function multipliers(recipe: RecipeV3): number[] {
  return [...new Set([1, ...(recipe.output.scaling.allowedMultipliers ?? [])])].filter((value) => value > 0).sort((left, right) => left - right)
}

function viableMultipliers(recipe: RecipeV3, allocations: GeneratorCandidate['allocations']): number[] {
  const guidance = recipe.output.planningGuidance
  const sourceOutput = guidance.inferredBatchBasis ? guidance.defaultMealPortions : recipe.output.sourceYield.amount ?? guidance.reviewedSourceYield?.amount ?? null
  const perPortion = recipe.output.planningGuidance.sourceServingsPerMealPortion?.value ?? null
  if (sourceOutput === null || perPortion === null) return multipliers(recipe).slice(0, 2)
  const requiredOutput = allocations.reduce((sum, allocation) => sum + allocation.mealPortions * perPortion, 0)
  const exactMultiplier = requiredOutput / sourceOutput
  const available = [exactMultiplier, ...multipliers(recipe)].filter((multiplier) => multiplierAllowed(recipe, multiplier))
  return [...new Set(available)].sort((a, b) => a - b).filter((multiplier) => sourceOutput * multiplier >= requiredOutput - 1e-9).slice(0, 2)
}

function assessmentFor(request: PlanningRequest, recipe: RecipeV3, service: 'refrigerated-leftover' | 'frozen-leftover') {
  return request.serviceAssessments.find((assessment) => assessment.recipeId === recipe.identity.recipeId
    && assessment.recipeRevisionId === recipe.identity.revisionId
    && assessment.applicableServices.includes(service)) ?? null
}

function candidate(recipe: RecipeV3, input: Omit<GeneratorCandidate, 'recipeId' | 'recipeRevisionId' | 'sourceYieldSelection' | 'ingredientSelections'>): GeneratorCandidate {
  return generatorCandidateSchema.parse({
    ...input,
    recipeId: recipe.identity.recipeId,
    recipeRevisionId: recipe.identity.revisionId,
    sourceYieldSelection: recipe.output.planningGuidance.reviewedSourceYield ?? null,
    ingredientSelections: ingredientSelections(recipe),
  })
}

function freshStart(request: PlanningRequest, recipe: RecipeV3, intendedAt: string, multiplier: number): string {
  const minutes = Math.ceil((reviewedMinutes(recipe) ?? 60) * cookingEffortScale(request, recipe, multiplier))
  return new Date(Date.parse(intendedAt) - minutes * 60_000).toISOString()
}

function prepStarts(request: PlanningRequest, recipe: RecipeV3, before: string, multiplier: number, earliestStorageStart: number, meal: 'breakfast' | 'lunch', options: Required<CandidateEnumerationOptions>): string[] {
  const minutes = reviewedMinutes(recipe) ?? 60
  const effortScale = cookingEffortScale(request, recipe, multiplier)
  const duration = Math.ceil(minutes * effortScale) * 60_000
  const active = recipe.effort.activeMinutes
  const activeMinutes = active.value !== null && ['reported', 'reviewed'].includes(active.confidence) && active.evidenceIds.length
    ? Math.ceil(active.value * effortScale) : null
  const starts: string[] = []
  const windows = request.cookingWindows
    .filter(({ cookingWindowId, start, end, maxActiveMinutes }) => (meal !== 'lunch' || !request.practicalPrep || !cookingWindowId.endsWith('-breakfast'))
      && (activeMinutes === null || activeMinutes <= maxActiveMinutes)
      && Math.max(Date.parse(start), earliestStorageStart) + duration <= Math.min(Date.parse(end), Date.parse(before)))
    .sort((left, right) => Number(right.cookingWindowId === 'cooking-window-initial-prep') - Number(left.cookingWindowId === 'cooking-window-initial-prep') || (request.practicalPrep ? Number(right.cookingWindowId === 'cooking-window-sunday-prep') - Number(left.cookingWindowId === 'cooking-window-sunday-prep') : 0) || Date.parse(right.end) - Date.parse(left.end))
    .slice(0, options.maxPrepWindowsPerRoute)
  for (const window of windows) {
    const latest = Math.min(Date.parse(window.end), Date.parse(before)) - duration
    const first = Math.max(Date.parse(window.start), earliestStorageStart)
    if (latest < first) continue
    starts.push(new Date(first).toISOString())
    if (request.practicalPrep && window.cookingWindowId === 'cooking-window-sunday-prep' && latest - first >= 90 * 60_000) starts.push(new Date(first + (latest - first) / 2).toISOString())
    if (latest > first) starts.push(new Date(latest).toISOString())
  }
  return [...new Set(starts)].sort()
}

function storedGroups<T>(values: T[], maximum: number): T[][] {
  const groups: T[][] = []
  for (let start = 0; start < values.length; start += 1) {
    for (let length = 1; length <= maximum && start + length <= values.length; length += 1) groups.push(values.slice(start, start + length))
  }
  return groups
}

function matchingRole(recipe: RecipeV3, meal: 'breakfast' | 'lunch' | 'dinner', stored: boolean): boolean {
  return recipe.mealRoles.primary.includes(meal) || (stored && meal === 'lunch' && recipe.mealRoles.primary.includes('dinner'))
}

export function enumerateGeneratorCandidates(requestInput: PlanningRequest, inputOptions: CandidateEnumerationOptions = {}): EnumeratedCandidateRoute[] {
  const request = requestInput
  const options = { ...DEFAULTS, ...inputOptions }
  const routes: EnumeratedCandidateRoute[] = []
  const evaluate = createCandidateFeasibilityEvaluator(request)
  const requirements = request.mealRequirements.filter((requirement) => requirement.status !== 'skipped' && requirement.requestedPortions > 0)

  const add = (routeId: string, pattern: CandidateRoutePattern, value: GeneratorCandidate) => {
    if (routes.length >= options.maxRoutes) return null
    const feasibility = evaluate(value)
    routes.push({ routeId, pattern, candidate: value, feasibility })
    return feasibility.status
  }

  // Spend the fresh route budget across dates so a large catalog cannot starve the end of the week.
  const freshPools = requirements.flatMap((requirement) => {
    if (!requirement.intendedAt) return []
    if (request.practicalPrep && requirement.meal === 'lunch' && !requirement.constraints.allowLunchCooking) return []
    const lock = request.lockedChoices.find(({ mealRequirementId }) => mealRequirementId === requirement.mealRequirementId)
    const recipes = request.recipeSnapshot.filter((item) => matchingRole(item, requirement.meal, false))
    if (lock) recipes.sort((left, right) => Number(right.identity.recipeId === lock.recipeId) - Number(left.identity.recipeId === lock.recipeId))
    return [{ requirement, intendedAt: requirement.intendedAt, recipes }]
  })
  const poolDepth = Math.max(0, ...freshPools.map(({ recipes }) => recipes.length))
  const freshLimit = request.practicalPrep && request.serviceAssessments.length ? Math.floor(options.maxRoutes * 0.60) : options.maxRoutes
  for (let index = 0; index < poolDepth && routes.length < freshLimit; index += 1) {
    for (const { requirement, intendedAt, recipes } of freshPools) {
      if (routes.length >= freshLimit) break
      const recipe = recipes[index]
      if (!recipe) continue
      const allocations = [{ mealRequirementId: requirement.mealRequirementId, mealPortions: requirement.requestedPortions, service: 'fresh' as const }]
      for (const multiplier of viableMultipliers(recipe, allocations)) {
        const suffix = sanitize(`${requirement.mealRequirementId}-${recipe.identity.slug}-fresh-x-${multiplier}`)
        const value = candidate(recipe, {
          candidateId: `candidate-${suffix}`,
          strategy: 'meal-time-cook',
          cookingStartsAt: freshStart(request, recipe, intendedAt, multiplier),
          storageStartsAt: null,
          batchMultiplier: multiplier,
          allocations,
          originMealRequirementId: null,
          serviceAssessmentId: null,
          serviceAssessmentRevisionId: null,
        })
        // Larger batches for the same fresh meal only add unallocated food.
        // Deliberate extras are represented by a route with stored allocations.
        if (add(`route-${suffix}`, 'fresh', value) === 'eligible') break
      }
    }
  }

  const dedicatedLimit = request.practicalPrep ? Math.floor(options.maxRoutes * 0.83) : options.maxRoutes
  dedicated: for (const meal of ['breakfast', 'lunch'] as const) {
    if (routes.length >= dedicatedLimit) break
    const mealRequirements = requirements.filter((requirement) => requirement.meal === meal && requirement.intendedAt).sort((left, right) => left.intendedAt!.localeCompare(right.intendedAt!))
    for (const recipe of request.recipeSnapshot.filter((item) => matchingRole(item, meal, true) && (!request.practicalPrep || item.suitability.prepareAhead.value === 'yes'))) {
      for (const group of storedGroups(mealRequirements, options.maxStoredMealsPerBatch)) {
        const firstService = group[0].intendedAt!
        const chilled = recipe.suitability.storageModes.find(({ mode }) => mode === 'refrigerated')?.maxDurationHours
        const freeze = request.practicalPrep ? assessmentFor(request, recipe, 'frozen-leftover') : null
        const lastService = Date.parse(group[group.length - 1].intendedAt!)
        const fridgeStart = chilled == null ? -Infinity : lastService - chilled * 3_600_000
        const requested = group.map((requirement) => ({
          mealRequirementId: requirement.mealRequirementId, mealPortions: requirement.requestedPortions,
          service: 'refrigerated-leftover' as const,
        }))
        for (const multiplier of viableMultipliers(recipe, requested)) {
          let feasibleSize = false
          for (const cookingStartsAt of prepStarts(request, recipe, firstService, multiplier, freeze ? -Infinity : fridgeStart, meal, options)) {
            // A passive rest cannot shorten the time already spent refrigerated.
            const storageStartsAt = cookingStartsAt
            const allocations = requested.map((allocation, index) => ({
              ...allocation,
              service: freeze && (chilled == null || Date.parse(group[index].intendedAt!) - Date.parse(storageStartsAt) > chilled * 3_600_000)
                ? 'frozen-leftover' as const : allocation.service,
            }))
            const assessment = allocations.some((meal) => meal.service === 'frozen-leftover') ? freeze : assessmentFor(request, recipe, 'refrigerated-leftover')
            if (routes.length >= dedicatedLimit) break dedicated
            const suffix = sanitize(`${group.map(({ mealRequirementId }) => mealRequirementId).join('-')}-${recipe.identity.slug}-prep-${cookingStartsAt}-x-${multiplier}`)
            const value = candidate(recipe, {
              candidateId: `candidate-${suffix}`,
              strategy: 'dedicated-prep',
              cookingStartsAt,
              storageStartsAt,
              batchMultiplier: multiplier,
              allocations,
              originMealRequirementId: null,
              serviceAssessmentId: assessment?.assessmentId ?? null,
              serviceAssessmentRevisionId: assessment?.assessmentRevisionId ?? null,
            })
            if (add(`route-${suffix}`, 'dedicated-prep', value) === 'eligible') feasibleSize = true
          }
          if (feasibleSize) break
        }
      }
    }
  }

  const dinners = requirements.filter(({ meal, intendedAt }) => meal === 'dinner' && intendedAt).sort((left, right) => left.intendedAt!.localeCompare(right.intendedAt!))
  const lunches = requirements.filter(({ meal, intendedAt }) => meal === 'lunch' && intendedAt).sort((left, right) => left.intendedAt!.localeCompare(right.intendedAt!))
  for (const dinner of dinners) {
    if (routes.length >= options.maxRoutes) break
    const laterLunches = lunches.filter((lunch) => lunch.intendedAt! > dinner.intendedAt!).slice(0, options.maxStoredMealsPerBatch)
    for (const recipe of request.recipeSnapshot.filter((item) => item.mealRoles.primary.includes('dinner') && (!request.practicalPrep || ['good', 'acceptable'].includes(item.suitability.leftoverQuality.value ?? '')))) {
      const assessment = assessmentFor(request, recipe, 'refrigerated-leftover')
      const groups = request.practicalPrep
        ? laterLunches.flatMap((lunch, index) => [[lunch], ...(options.maxStoredMealsPerBatch >= 2 ? laterLunches.slice(index + 1).map((other) => [lunch, other]) : [])])
        : storedGroups(laterLunches, Math.min(2, options.maxStoredMealsPerBatch)).filter((items) => items[0] === laterLunches[0])
      for (const group of groups) {
        const allocations: GeneratorCandidate['allocations'] = [
          { mealRequirementId: dinner.mealRequirementId, mealPortions: dinner.requestedPortions, service: 'fresh' },
          ...group.map((requirement) => ({ mealRequirementId: requirement.mealRequirementId, mealPortions: requirement.requestedPortions, service: 'refrigerated-leftover' as const })),
        ]
        for (const multiplier of viableMultipliers(recipe, allocations)) {
          const suffix = sanitize(`${dinner.mealRequirementId}-${group.map(({ mealRequirementId }) => mealRequirementId).join('-')}-${recipe.identity.slug}-leftovers-x-${multiplier}`)
          const value = candidate(recipe, {
            candidateId: `candidate-${suffix}`,
            strategy: 'prior-meal-batch',
            cookingStartsAt: freshStart(request, recipe, dinner.intendedAt!, multiplier),
            storageStartsAt: null,
            batchMultiplier: multiplier,
            allocations,
            originMealRequirementId: dinner.mealRequirementId,
            serviceAssessmentId: assessment?.assessmentId ?? null,
            serviceAssessmentRevisionId: assessment?.assessmentRevisionId ?? null,
          })
          if (add(`route-${suffix}`, 'prior-meal-leftovers', value) === 'eligible') break
        }
      }
    }
  }

  return routes.sort((left, right) => left.routeId.localeCompare(right.routeId))
}
