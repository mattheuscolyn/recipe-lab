import { z } from 'zod'
import { unitCodeSchema, type CanonicalIngredient } from './catalog'
import { enumerateGeneratorCandidates, type CandidateEnumerationOptions, type EnumeratedCandidateRoute } from './candidateEnumerationV3'
import { cookingEffortScale, planningRequestSchema, rejectedReasonSchema, type PlanningRequest } from './generatorV3'
import { buildBatchGroceryDemand, type BatchGroceryDemand } from './planningGroceryV3'
import { createBasketPricer } from './basketPricing'
import { convertQuantity } from './units'
import { allocateBatchToMeals, batchSchema, cookEventSchema, localDateForInstant, mealAllocationSchema, planCookingBatch, scheduleCookEvent, type Batch, type CookEvent, type MealAllocation } from './planningV3'

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}-[a-z0-9-]+$`))

const groceryDemandSchema: z.ZodType<BatchGroceryDemand> = z.object({
  scope: z.enum(['historical', 'outstanding']),
  lines: z.array(z.object({
    canonicalIngredientId: id('ingredient'),
    variantId: id('variant'),
    name: z.string(),
    variant: z.string(),
    total: z.number().nullable(),
    knownSubtotal: z.number().nonnegative(),
    unit: unitCodeSchema,
    contributions: z.array(z.object({
      batchId: id('batch'), recipeId: z.string().uuid(), recipeRevisionId: id('revision'), requirementId: id('requirement'), originalText: z.string(), amount: z.number().nullable(), unit: unitCodeSchema, approximate: z.boolean(), optional: z.boolean(), confidence: z.enum(['reviewed', 'needs-review']), note: z.string().nullable(),
    })),
    optional: z.boolean(),
    unresolved: z.boolean(),
    uncertainties: z.array(z.string()),
    pantry: z.object({ applied: z.number().nonnegative(), toBuy: z.number().nullable(), knownToBuy: z.number().nonnegative(), matchedAvailabilityIds: z.array(id('availability')), checkAvailabilityIds: z.array(id('availability')) }),
  })),
  uncertainties: z.array(z.string()),
}) as z.ZodType<BatchGroceryDemand>

const scoreSchema = z.object({
  total: z.number(),
  coveredRequirements: z.number().int().nonnegative(),
  distinctDinners: z.number().int().nonnegative(),
  preferredMealCount: z.number().int().nonnegative(),
  likedMealCount: z.number().int().nonnegative(),
  dislikedMealCount: z.number().int().nonnegative(),
  dinnerRepeatCount: z.number().int().nonnegative(),
  consecutiveDinnerRepeatCount: z.number().int().nonnegative(),
  breakfastRepeatCount: z.number().int().nonnegative(),
  activeCookingMinutes: z.number().nonnegative(),
  pantryMatchedRequirementCount: z.number().int().nonnegative(),
  plannedRemainder: z.number().nonnegative(),
})

export const weekDraftSchema = z.object({
  schemaVersion: z.literal(1),
  proposalId: id('proposal'),
  requestId: id('planning-request'),
  status: z.enum(['complete', 'incomplete']),
  search: z.object({ bounded: z.literal(true), nodesVisited: z.number().int().positive(), nodeLimit: z.number().int().positive(), routeLimit: z.number().int().positive(), routeLimitReached: z.boolean(), enumeratedRouteCount: z.number().int().nonnegative(), eligibleRouteCount: z.number().int().nonnegative(), completeSolutionsEvaluated: z.number().int().nonnegative(), completeSolutionLimit: z.number().int().positive(), backtrackCount: z.number().int().nonnegative(), exhausted: z.boolean() }),
  score: scoreSchema,
  selectedRoutes: z.array(z.object({ routeId: id('route'), pattern: z.enum(['fresh', 'dedicated-prep', 'prior-meal-leftovers', 'prepared-inventory']), candidateId: id('candidate').nullable(), recipeId: z.string().uuid(), recipeRevisionId: id('revision'), mealRequirementIds: z.array(id('meal-requirement')).min(1), cookingStartsAt: z.iso.datetime().nullable(), expectedReadyAt: z.iso.datetime().nullable(), cookingWindowId: id('cooking-window').nullable(), activeMinutes: z.number().nonnegative(), preparedFoodLotId: id('prepared-lot').nullable(), ingredientSelections: z.array(z.object({ requirementId: id('requirement'), selection: z.enum(['primary', 'alternative', 'excluded-optional']), alternativeId: id('alternative').nullable() })), explanations: z.array(z.string()) })),
  meals: z.array(z.object({ mealRequirementId: id('meal-requirement'), date: z.iso.date(), meal: z.enum(['breakfast', 'lunch', 'dinner']), requestedPortions: z.number().int().nonnegative(), status: z.enum(['planned', 'skipped', 'unmet']), recipeId: z.string().uuid().nullable(), recipeRevisionId: id('revision').nullable(), allocationId: id('allocation').nullable(), service: z.enum(['fresh', 'refrigerated-leftover', 'frozen-leftover']).nullable(), routeId: id('route').nullable() })),
  cookEvents: z.array(cookEventSchema),
  batches: z.array(batchSchema),
  allocations: z.array(mealAllocationSchema),
  groceryDemand: groceryDemandSchema,
  shoppingReadiness: z.object({ status: z.enum(['ready', 'review-needed']), unresolvedLineCount: z.number().int().nonnegative(), uncertaintyCount: z.number().int().nonnegative(), pricesAvailable: z.boolean() }),
  explanations: z.array(z.object({ code: z.string(), message: z.string(), entityIds: z.array(z.string()) })),
  rejectedAlternatives: z.array(z.object({ routeId: id('route'), recipeId: z.string().uuid(), recipeRevisionId: id('revision'), mealRequirementIds: z.array(id('meal-requirement')), status: z.enum(['rejected', 'review-needed']), reasons: z.array(rejectedReasonSchema) })),
  unselectedEligibleAlternatives: z.array(z.object({ routeId: id('route'), recipeId: z.string().uuid(), recipeRevisionId: id('revision'), mealRequirementIds: z.array(id('meal-requirement')), reason: z.enum(['slot-already-covered', 'cooking-conflict', 'lower-score']) })),
  unmetRequirements: z.array(z.object({ mealRequirementId: id('meal-requirement'), blockers: z.array(z.object({ code: z.string(), count: z.number().int().positive() })) })),
})

export type WeekDraft = z.infer<typeof weekDraftSchema>

export type GenerateWeekDraftOptions = CandidateEnumerationOptions & {
  maxSearchNodes?: number
  maxOptionsPerRequirement?: number
  maxCompleteSolutions?: number
}

type RealizedRoute = {
  routeId: string
  pattern: 'fresh' | 'dedicated-prep' | 'prior-meal-leftovers' | 'prepared-inventory'
  candidate: EnumeratedCandidateRoute['candidate'] | null
  recipeId: string
  recipeRevisionId: string
  recipeTitle: string
  batch: Batch | null
  cookEvent: CookEvent | null
  allocations: MealAllocation[]
  remainder: number
  activeMinutes: number
  cookingWindowId: string | null
  cookingStartsAt: string | null
  expectedReadyAt: string | null
  preparedFoodLotId: string | null
}

type SearchState = { routes: RealizedRoute[]; covered: Set<string> }

const DEFAULT_SEARCH = { maxSearchNodes: 40_000, maxOptionsPerRequirement: 16, maxCompleteSolutions: 25, maxRoutes: 2_000 }

function realizeRoute(request: PlanningRequest, route: EnumeratedCandidateRoute): RealizedRoute | null {
  if (route.feasibility.status !== 'eligible' || !route.feasibility.timing) return null
  const recipe = request.recipeSnapshot.find(({ identity }) => identity.recipeId === route.candidate.recipeId && identity.revisionId === route.candidate.recipeRevisionId)
  if (!recipe) return null
  try {
    const suffix = route.routeId.replace(/^route-/, '')
    const batch = planCookingBatch(recipe, { batchId: `batch-${suffix}`, groceryDemandId: `grocery-demand-${suffix}`, multiplier: route.candidate.batchMultiplier, sourceYieldSelection: route.candidate.sourceYieldSelection ?? undefined })
    const cookEvent = scheduleCookEvent(recipe, batch, { cookEventId: `cook-event-${suffix}`, intendedAt: route.feasibility.timing.expectedReadyAt })
    const requirements = new Map(request.mealRequirements.map((requirement) => [requirement.mealRequirementId, requirement]))
    const result = allocateBatchToMeals(recipe, batch, cookEvent, route.candidate.allocations.map((allocation, index) => ({
      allocationId: `allocation-${suffix}-${index + 1}`,
      requirement: requirements.get(allocation.mealRequirementId)!,
      mealPortions: allocation.mealPortions,
      service: allocation.service,
      storageStartedAt: allocation.service === 'fresh' ? null : route.candidate.storageStartsAt,
    })))
    return {
      routeId: route.routeId,
      pattern: route.pattern,
      candidate: route.candidate,
      recipeId: route.candidate.recipeId,
      recipeRevisionId: route.candidate.recipeRevisionId,
      recipeTitle: recipe.identity.title,
      batch,
      cookEvent,
      allocations: result.allocations,
      remainder: result.remainder.amount,
      activeMinutes: Math.ceil((recipe.effort.activeMinutes.value ?? 0) * cookingEffortScale(request, recipe, route.candidate.batchMultiplier)),
      cookingWindowId: route.feasibility.timing.cookingWindowId,
      cookingStartsAt: route.candidate.cookingStartsAt,
      expectedReadyAt: route.feasibility.timing.expectedReadyAt,
      preparedFoodLotId: null,
    }
  } catch {
    return null
  }
}

function reviewedFact(value: { value: unknown; confidence: string; evidenceIds: string[] }): boolean {
  return value.value !== null && ['reported', 'reviewed'].includes(value.confidence) && value.evidenceIds.length > 0
}

function inventoryServiceAllowed(request: PlanningRequest, recipeId: string, recipeRevisionId: string, requirement: PlanningRequest['mealRequirements'][number], service: MealAllocation['service']): boolean {
  const assessment = request.serviceAssessments.find((item) => item.recipeId === recipeId && item.recipeRevisionId === recipeRevisionId && item.applicableServices.includes(service))
  if ((requirement.constraints.maxActiveMinutes !== null || requirement.constraints.maxElapsedMinutes !== null || (requirement.meal === 'lunch' && request.officeLunchPolicy.enabled)) && !assessment) return false
  if (!assessment) return true
  if (requirement.constraints.maxActiveMinutes !== null && (!reviewedFact(assessment.activeMinutes) || Number(assessment.activeMinutes.value) > requirement.constraints.maxActiveMinutes)) return false
  if (requirement.constraints.maxElapsedMinutes !== null && (!reviewedFact(assessment.elapsedMinutes) || Number(assessment.elapsedMinutes.value) > requirement.constraints.maxElapsedMinutes)) return false
  if (requirement.meal !== 'lunch' || !request.officeLunchPolicy.enabled) return true
  const policy = request.officeLunchPolicy
  if (!reviewedFact(assessment.assembly) || (policy.maxAssembly === 'none' && assessment.assembly.value !== 'none') || (policy.maxAssembly === 'simple' && assessment.assembly.value === 'intensive')) return false
  if (policy.requireReheatingSuitable && (!reviewedFact(assessment.reheating) || !['not-needed', 'suitable'].includes(String(assessment.reheating.value)))) return false
  if (!policy.allowIntrusiveOdors && (!reviewedFact(assessment.odor) || assessment.odor.value !== 'low')) return false
  if (!policy.allowRiceBased && (!reviewedFact(assessment.riceBased) || assessment.riceBased.value !== false)) return false
  return true
}

type InventoryEnumeration = { routes: RealizedRoute[]; blockers: Map<string, Set<string>> }

function inventoryRoutes(request: PlanningRequest): InventoryEnumeration {
  const routes: RealizedRoute[] = []
  const blockers = new Map<string, Set<string>>()
  const addBlocker = (requirementIds: string[], code: string) => requirementIds.forEach((requirementId) => {
    const values = blockers.get(requirementId) ?? new Set<string>()
    values.add(code)
    blockers.set(requirementId, values)
  })
  for (const lot of request.preparedLots.filter(({ state }) => state === 'available')) {
    const recipe = request.recipeSnapshot.find(({ identity }) => identity.recipeId === lot.recipeId && identity.revisionId === lot.recipeRevisionId)
    if (!recipe?.review.readiness.recommendationReady) continue
    if (request.hardConstraints.avoidedRecipeIds.includes(recipe.identity.recipeId)) continue
    if (!reviewedFact(recipe.suitability.leftoverQuality) || !['good', 'acceptable'].includes(String(recipe.suitability.leftoverQuality.value))) continue
    const possibleIngredients = new Set(recipe.requirements.flatMap((requirement) => [requirement.canonicalIngredientId, ...requirement.alternatives.map(({ canonicalIngredientId }) => canonicalIngredientId)]))
    if (request.hardConstraints.avoidedIngredientIds.some((ingredientId) => possibleIngredients.has(ingredientId))) continue
    const guidance = recipe.output.planningGuidance.sourceServingsPerMealPortion
    if (!guidance || !reviewedFact(guidance) || typeof guidance.value !== 'number') continue
    const servingsPerPortion = guidance.value
    const service: MealAllocation['service'] | null = lot.storageMode === 'refrigerated' ? 'refrigerated-leftover' : lot.storageMode === 'frozen' ? 'frozen-leftover' : null
    if (!service) continue
    const potential = request.mealRequirements.filter((requirement) => {
      if (requirement.status === 'skipped' || !requirement.intendedAt || requirement.requestedPortions <= 0) return false
      const role = recipe.mealRoles.primary.includes(requirement.meal) || (requirement.meal === 'lunch' && recipe.mealRoles.primary.includes('dinner'))
      if (!role || requirement.constraints.avoidRecipeIds.includes(recipe.identity.recipeId)) return false
      const selectedIngredients = new Set(recipe.requirements.filter(({ optional }) => !optional).map(({ canonicalIngredientId }) => canonicalIngredientId))
      if (requirement.constraints.mustUseIngredientIds.some((ingredientId) => !selectedIngredients.has(ingredientId))) return false
      const lock = request.lockedChoices.find(({ mealRequirementId }) => mealRequirementId === requirement.mealRequirementId)
      return !requirement.lock.locked || Boolean(lock && lock.recipeId === recipe.identity.recipeId && lock.recipeRevisionId === recipe.identity.revisionId)
    })
    const potentialIds = potential.map(({ mealRequirementId }) => mealRequirementId)
    const storage = recipe.suitability.storageModes.find(({ mode }) => mode === lot.storageMode)
    if (!storage || storage.maxDurationHours === null || !['reported', 'reviewed'].includes(storage.confidence) || !storage.evidenceIds.length || lot.bestUseWindow.evidenceIds.some((evidenceId) => !storage.evidenceIds.includes(evidenceId))) {
      addBlocker(potentialIds, 'prepared-inventory-storage-review-required')
      continue
    }
    if (lot.bestUseWindow.end === null) {
      addBlocker(potentialIds, 'prepared-inventory-best-use-end-required')
      continue
    }
    if (service === 'frozen-leftover') {
      if (!reviewedFact(recipe.suitability.thawRequired)) {
        addBlocker(potentialIds, 'prepared-inventory-thaw-review-required')
        continue
      }
      if (recipe.suitability.thawRequired.value === true) {
        addBlocker(potentialIds, 'prepared-inventory-thaw-task-required')
        continue
      }
      const frozenAssessment = request.serviceAssessments.find((assessment) => assessment.recipeId === recipe.identity.recipeId && assessment.recipeRevisionId === recipe.identity.revisionId && assessment.applicableServices.includes('frozen-leftover'))
      if (!reviewedFact(recipe.suitability.reheatMethod) || !frozenAssessment || !reviewedFact(frozenAssessment.reheating) || !['not-needed', 'suitable'].includes(String(frozenAssessment.reheating.value))) {
        addBlocker(potentialIds, 'prepared-inventory-reheat-review-required')
        continue
      }
    }
    const reviewedStorageEnd = Date.parse(lot.storedAt) + storage.maxDurationHours * 3_600_000
    const effectiveStorageEnd = Math.min(Date.parse(lot.bestUseWindow.end), reviewedStorageEnd)
    const expectedOutputKind = recipe.output.kind === 'discrete-items' ? 'discrete-item' : recipe.output.kind === 'fixed-portions' ? 'fixed-portion' : 'source-serving'
    if (lot.remainingAmount.kind !== expectedOutputKind) continue
    const matching = potential.filter((requirement) => {
      const instant = Date.parse(requirement.intendedAt!)
      if (instant < Date.parse(lot.bestUseWindow.start) || instant > effectiveStorageEnd) {
        addBlocker([requirement.mealRequirementId], 'prepared-inventory-storage-expired')
        return false
      }
      if (!inventoryServiceAllowed(request, recipe.identity.recipeId, recipe.identity.revisionId, requirement, service)) {
        addBlocker([requirement.mealRequirementId], 'prepared-inventory-service-review-required')
        return false
      }
      return true
    }).sort((left, right) => left.intendedAt!.localeCompare(right.intendedAt!))
    for (let start = 0; start < matching.length; start += 1) {
      let amount = 0
      for (let end = start; end < Math.min(matching.length, start + 4); end += 1) {
        amount += matching[end].requestedPortions * servingsPerPortion
        if (amount > lot.remainingAmount.amount + 1e-9) break
        if (lot.remainingAmount.kind === 'discrete-item' && !Number.isInteger(amount)) continue
        const suffix = `${lot.preparedFoodLotId.replace(/^prepared-lot-/, '')}-${start + 1}-${end + 1}`
        const group = matching.slice(start, end + 1)
        const allocations = group.map((requirement, index) => mealAllocationSchema.parse({
          allocationId: `allocation-inventory-${suffix}-${index + 1}`,
          mealRequirementId: requirement.mealRequirementId,
          source: { kind: 'prepared-lot', preparedFoodLotId: lot.preparedFoodLotId },
          amount: lot.remainingAmount.kind === 'discrete-item' ? { kind: 'discrete-item', amount: requirement.requestedPortions * servingsPerPortion, itemName: lot.remainingAmount.itemName } : { kind: lot.remainingAmount.kind, amount: requirement.requestedPortions * servingsPerPortion },
          mealPortionsSatisfied: requirement.requestedPortions,
          service,
          storageEvidenceIds: lot.bestUseWindow.evidenceIds,
          state: 'proposed',
        }))
        routes.push({
          routeId: `route-inventory-${suffix}`,
          pattern: 'prepared-inventory',
          candidate: null,
          recipeId: recipe.identity.recipeId,
          recipeRevisionId: recipe.identity.revisionId,
          recipeTitle: recipe.identity.title,
          batch: null,
          cookEvent: null,
          allocations,
          remainder: lot.remainingAmount.amount - amount,
          activeMinutes: 0,
          cookingWindowId: null,
          cookingStartsAt: null,
          expectedReadyAt: null,
          preparedFoodLotId: lot.preparedFoodLotId,
        })
      }
    }
  }
  return { routes, blockers }
}

function overlaps(left: RealizedRoute, right: RealizedRoute): boolean {
  if (!left.cookingStartsAt || !left.expectedReadyAt || !right.cookingStartsAt || !right.expectedReadyAt) return false
  const leftStart = Date.parse(left.cookingStartsAt)
  const leftEnd = Date.parse(left.expectedReadyAt)
  const rightStart = Date.parse(right.cookingStartsAt)
  const rightEnd = Date.parse(right.expectedReadyAt)
  return leftStart < rightEnd && rightStart < leftEnd
}

function routeIncompatibility(request: PlanningRequest, route: RealizedRoute, state: SearchState): string | null {
  if (route.allocations.some(({ mealRequirementId }) => state.covered.has(mealRequirementId))) return 'meal-already-covered'
  if (route.preparedFoodLotId && state.routes.some(({ preparedFoodLotId }) => preparedFoodLotId === route.preparedFoodLotId)) return 'prepared-inventory-already-allocated'
  if (route.cookingWindowId) {
    const window = request.cookingWindows.find(({ cookingWindowId }) => cookingWindowId === route.cookingWindowId)
    if (!window) return 'cooking-window-unavailable'
    const activeMinutes = state.routes.filter(({ cookingWindowId }) => cookingWindowId === route.cookingWindowId).reduce((sum, selected) => sum + selected.activeMinutes, route.activeMinutes)
    if (activeMinutes > window.maxActiveMinutes) return 'cooking-window-capacity-exceeded'
  }
  if (state.routes.some((selected) => overlaps(route, selected))) return 'cooking-conflict'
  return null
}

function routeCompatible(request: PlanningRequest, route: RealizedRoute, state: SearchState): boolean {
  return routeIncompatibility(request, route, state) === null
}

export function recentRecipeIds(request: PlanningRequest) {
  const lookback = request.recentLookbackDays ?? 28
  const first = request.mealRequirements.find(({ date }) => date === request.horizon.start)
  const anchor = request.historyAsOf && request.historyAsOf > request.horizon.start ? request.historyAsOf : request.horizon.start
  const start = Date.parse(`${anchor}T00:00:00.000Z`)
  const localDate = (value: string) => first ? new Intl.DateTimeFormat('en-CA', { timeZone: first.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value)) : value.slice(0, 10)
  return new Set(lookback ? request.recentMeals.filter(({ servedAt }) => {
    const day = Date.parse(`${localDate(servedAt)}T00:00:00.000Z`)
    return day >= start - lookback * 86_400_000 && day <= start
  }).map(({ recipeId }) => recipeId) : [])
}

function ratingScore(request: PlanningRequest, recipeId: string) {
  const rating = request.preferences.householdRecipePreferences.find((item) => item.recipeId === recipeId)?.rating
  return rating == null ? 0 : [-30_000, -12_000, 0, 4_000, 8_000][rating - 1]
}

const mealStyle = new WeakMap<PlanningRequest['recipeSnapshot'][number], [string | undefined, string | undefined]>()

function knownMealStyle(recipe: PlanningRequest['recipeSnapshot'][number]) {
  let style = mealStyle.get(recipe)
  if (!style) {
    const title = recipe.identity.title.toLowerCase()
    const main = title.match(/\b(chicken|turkey|beef|pork|fish|salmon|cod|tuna|shrimp|tofu|black beans?|lentils?|chickpeas?|eggs?)\b/)?.[1]
    const preparation = title.match(/\b(stir[- ]fry|soup|bake|roast(?:ed)?|chilled|grill(?:ed)?|simmered|salad|sheet[- ]pan)\b/)?.[1]
    style = [main?.replace(/^(salmon|cod|tuna)$/, 'fish'), preparation?.replace(/ /g, '-')]
    mealStyle.set(recipe, style)
  }
  return style
}

function practicalMealPenalty(routes: RealizedRoute[], requirements: Map<string, PlanningRequest['mealRequirements'][number]>, recipes: Map<string, PlanningRequest['recipeSnapshot'][number]>) {
  const lunches = new Map<string, string>()
  const dinners = new Map<string, string>()
  const cooked = routes.filter(({ batch }) => batch !== null)
  for (const route of routes) {
    for (const { mealRequirementId } of route.allocations) {
      const meal = requirements.get(mealRequirementId)!
      if (meal.meal === 'lunch') lunches.set(meal.date, route.recipeId)
      if (meal.meal === 'dinner') dinners.set(meal.date, route.recipeId)
    }
  }
  const sameDay = [...lunches].filter(([date, recipe]) => dinners.get(date) === recipe).length
  const orderedDinners = [...dinners].sort(([left], [right]) => left.localeCompare(right))
  const stylePenalty = orderedDinners.reduce((sum, [date, id], index) => {
    const recipe = recipes.get(id)
    if (!recipe) return sum
    const style = knownMealStyle(recipe)
    const related = [lunches.get(date), orderedDinners[index - 1]?.[1]].flatMap((other) => other && other !== id && recipes.has(other) ? [knownMealStyle(recipes.get(other)!)] : [])
    return sum + related.reduce((penalty, other) => penalty + (style[0] && style[0] === other[0] ? 2_200 : 0)
      + (style[1] && style[1] === other[1] ? 1_500 : 0), 0)
  }, 0)
  // Walk the requested lunch slots, including any that are still unassigned.
  const lunchDates = [...requirements.values()].filter(({ meal, status }) => meal === 'lunch' && status !== 'skipped').map(({ date }) => date).sort()
  const longRepeats = lunchDates.filter((date, index) => {
    const recipe = lunches.get(date)
    return recipe && index >= 2 && lunches.get(lunchDates[index - 1]) === recipe && lunches.get(lunchDates[index - 2]) === recipe
  }).length
  const repeatBatches = cooked.length - new Set(cooked.map(({ recipeId }) => recipeId)).size
  const surplus = cooked.reduce((total, route) => total + route.remainder, 0)
  return sameDay * 24_000 + longRepeats * 13_000 + repeatBatches * 8_000 + cooked.length * 1_400 + surplus * 3_000 + stylePenalty
}

function planScore(request: PlanningRequest, routes: RealizedRoute[], recent: Set<string>, basketPenalty = 0): z.infer<typeof scoreSchema> {
  const recipeById = new Map(request.recipeSnapshot.map((recipe) => [recipe.identity.recipeId, recipe]))
  const requirementById = new Map(request.mealRequirements.map((requirement) => [requirement.mealRequirementId, requirement]))
  const dinnerMeals = routes.flatMap((route) => route.allocations.filter(({ mealRequirementId }) => requirementById.get(mealRequirementId)?.meal === 'dinner').map(({ mealRequirementId }) => ({ recipeId: route.recipeId, intendedAt: requirementById.get(mealRequirementId)?.intendedAt ?? requirementById.get(mealRequirementId)?.date ?? '' }))).sort((left, right) => left.intendedAt.localeCompare(right.intendedAt)).map(({ recipeId }) => recipeId)
  const breakfastMeals = routes.flatMap((route) => route.allocations.filter(({ mealRequirementId }) => requirementById.get(mealRequirementId)?.meal === 'breakfast').map(() => route.recipeId))
  const distinctDinners = new Set(dinnerMeals).size
  const dinnerRepeatCount = dinnerMeals.length - distinctDinners
  const consecutiveDinnerRepeatCount = dinnerMeals.slice(1).filter((recipeId, index) => recipeId === dinnerMeals[index]).length
  const breakfastRepeatCount = breakfastMeals.length - new Set(breakfastMeals).size
  let preferredMealCount = 0
  let likedMealCount = 0
  let dislikedMealCount = 0
  for (const route of routes) {
    const preference = request.preferences.householdRecipePreferences.find(({ recipeId }) => recipeId === route.recipeId)
    if (request.preferences.preferredRecipeIds.includes(route.recipeId)) preferredMealCount += route.allocations.length
    if (preference?.likedVotes && !preference.dislikedVotes) likedMealCount += route.allocations.length
    if (preference?.dislikedVotes) dislikedMealCount += route.allocations.length
  }
  let pantryMatchedRequirementCount = 0
  let useSoon = 0
  for (const route of routes) {
    const recipe = recipeById.get(route.recipeId)!
    const reuse = pantryReuse(request, route, recipe)
    pantryMatchedRequirementCount += reuse.matches
    useSoon += reuse.useSoon
  }
  const coveredRequirements = new Set(routes.flatMap(({ allocations }) => allocations.map(({ mealRequirementId }) => mealRequirementId))).size
  const activeCookingMinutes = routes.reduce((sum, route) => sum + route.activeMinutes, 0)
  const plannedRemainder = routes.reduce((sum, route) => sum + route.remainder, 0)
  // A batch receives one recency penalty, even when it intentionally feeds multiple meals.
  const householdScore = routes.reduce((sum, route) => sum + ratingScore(request, route.recipeId) * route.allocations.length - (recent.has(route.recipeId) ? 16_000 : 0), 0)
  const prepAdvantage = request.practicalPrep ? routes.reduce((sum, route) => sum + (route.cookingWindowId === 'cooking-window-sunday-prep' ? 500 * route.allocations.length : route.pattern === 'dedicated-prep' ? -500 : 0) + (route.pattern === 'prior-meal-leftovers' ? 600 : 0), 0) : 0
  const practicalPenalty = request.practicalPrep ? practicalMealPenalty(routes, requirementById, recipeById) : 0
  const total = coveredRequirements * 100_000 + distinctDinners * 10_000 + preferredMealCount * 2_000 + likedMealCount * 2_000 - dislikedMealCount * 50_000 - dinnerRepeatCount * 1_000 - consecutiveDinnerRepeatCount * 4_000 - breakfastRepeatCount * 25 - activeCookingMinutes * 5 + pantryMatchedRequirementCount * 10 + useSoon * 400 - plannedRemainder * 20 + householdScore + prepAdvantage - practicalPenalty - basketPenalty
  return { total, coveredRequirements, distinctDinners, preferredMealCount, likedMealCount, dislikedMealCount, dinnerRepeatCount, consecutiveDinnerRepeatCount, breakfastRepeatCount, activeCookingMinutes, pantryMatchedRequirementCount, plannedRemainder }
}

const routePantryReuse = new WeakMap<RealizedRoute, { matches: number; useSoon: number }>()

function pantryReuse(request: PlanningRequest, route: RealizedRoute, recipe: PlanningRequest['recipeSnapshot'][number]) {
  if (!route.cookingStartsAt || !request.pantry.length) return { matches: 0, useSoon: 0 }
  const cached = routePantryReuse.get(route)
  if (cached) return cached
  const date = localDateForInstant(route.cookingStartsAt, request.mealRequirements[0]?.timeZone ?? 'UTC')
  let matches = 0
  let useSoon = 0
  for (const requirement of recipe.requirements) {
    const selection = route.candidate?.ingredientSelections.find(({ requirementId }) => requirementId === requirement.requirementId)
    if (selection?.selection === 'excluded-optional' || (requirement.optional && !selection)) continue
    const alternative = requirement.alternatives.find(({ alternativeId }) => alternativeId === selection?.alternativeId)
    const component = alternative ?? requirement
    const required = alternative?.quantity ?? requirement.selectedPlanningQuantity
    if (!required?.amount) continue
    const compatible = request.pantry.filter((lot) => {
      if (lot.canonicalIngredientId !== component.canonicalIngredientId || lot.variantId !== component.variantId
        || lot.confidence !== 'confirmed-measured' || !lot.quantity?.amount || (lot.bestBy && lot.bestBy < date)) return false
      try { return convertQuantity(lot.quantity, required.unit).amount > 0 } catch { return false }
    })
    if (compatible.length) matches += 1
    if (compatible.some(({ bestBy }) => bestBy && bestBy <= request.horizon.end)) useSoon += 1
  }
  const result = { matches, useSoon }
  routePantryReuse.set(route, result)
  return result
}

function routeOrderingScore(request: PlanningRequest, route: RealizedRoute, state: SearchState, recent: Set<string>): number {
  const requirements = new Map(request.mealRequirements.map((item) => [item.mealRequirementId, item]))
  const selectedDinnerIds = new Set(state.routes.flatMap((item) => item.allocations.some(({ mealRequirementId }) => requirements.get(mealRequirementId)?.meal === 'dinner') ? [item.recipeId] : []))
  const coversDinner = route.allocations.some(({ mealRequirementId }) => requirements.get(mealRequirementId)?.meal === 'dinner')
  const variety = !coversDinner ? 0 : selectedDinnerIds.has(route.recipeId) ? (request.practicalPrep ? -4_500 : 0) : (request.practicalPrep ? 15_000 : 10_000)
  const preference = request.preferences.householdRecipePreferences.find(({ recipeId }) => recipeId === route.recipeId)
  const dislike = preference?.dislikedVotes ? 50_000 : 0
  const acceptance = request.preferences.preferredRecipeIds.includes(route.recipeId) || (preference?.likedVotes && !preference.dislikedVotes) ? 2_000 : 0
  const batchReuse = route.pattern === 'prior-meal-leftovers' ? 20_000 : 0
  const inventoryReuse = route.pattern === 'prepared-inventory' ? 30_000 : 0
  const recipe = request.pantry.length ? request.recipeSnapshot.find(({ identity }) => identity.recipeId === route.recipeId && identity.revisionId === route.recipeRevisionId) : undefined
  const useSoon = recipe ? pantryReuse(request, route, recipe).useSoon : 0
  const recipes = new Map(request.recipeSnapshot.map((item) => [item.identity.recipeId, item]))
  const practicalPenalty = request.practicalPrep
    ? practicalMealPenalty([...state.routes, route], requirements, recipes) - practicalMealPenalty(state.routes, requirements, recipes)
    : 0
  const coverageWeight = request.practicalPrep ? 16_000 : 100_000
  return route.allocations.length * coverageWeight + variety + acceptance + batchReuse + inventoryReuse - practicalPenalty + useSoon * 400 - dislike - route.activeMinutes * 5 - route.remainder * 20 + ratingScore(request, route.recipeId) * route.allocations.length - (recent.has(route.recipeId) ? 16_000 : 0)
}

function requirementOrder(request: PlanningRequest) {
  const rank = { dinner: 0, breakfast: 1, lunch: 2 }
  const firstLunch = request.practicalPrep ? request.mealRequirements.filter(({ status, meal }) => status !== 'skipped' && meal === 'lunch').sort((a, b) => a.date.localeCompare(b.date))[0] : null
  return request.mealRequirements.filter(({ status }) => status !== 'skipped').sort((left, right) => Number(right.lock.locked) - Number(left.lock.locked)
    || Number(right === firstLunch) - Number(left === firstLunch) || rank[left.meal] - rank[right.meal] || left.date.localeCompare(right.date) || left.mealRequirementId.localeCompare(right.mealRequirementId))
}

function selectedRouteExplanation(request: PlanningRequest, route: RealizedRoute): string[] {
  const requirements = new Map(request.mealRequirements.map((item) => [item.mealRequirementId, item]))
  const messages = [`Selected ${route.recipeTitle} for ${route.allocations.length} meal slot${route.allocations.length === 1 ? '' : 's'}.`]
  if (route.pattern === 'prior-meal-leftovers') messages.push('One cooking batch supplies a fresh dinner and verified later leftovers.')
  if (route.pattern === 'dedicated-prep') messages.push('Advance preparation fits a cooking window and verified storage/service limits.')
  if (route.pattern === 'prepared-inventory') messages.push('Existing prepared food is reserved within its versioned best-use window and adds no grocery demand.')
  if (route.allocations.some(({ mealRequirementId }) => requirements.get(mealRequirementId)?.meal === 'dinner')) messages.push('Dinner variety is scored ahead of ingredient reuse and waste.')
  return messages
}

export function generateWeekDraft(input: { request: PlanningRequest; ingredients: CanonicalIngredient[]; options?: GenerateWeekDraftOptions }): WeekDraft {
  const request = planningRequestSchema.parse(input.request)
  const options = { ...DEFAULT_SEARCH, ...(input.options ?? {}) }
  for (const [name, value] of Object.entries(options)) {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
  }
  const enumerated = enumerateGeneratorCandidates(request, options)
  const routeLimitReached = enumerated.length >= options.maxRoutes
  const cookedRoutes = enumerated.map((route) => realizeRoute(request, route)).filter((route): route is RealizedRoute => route !== null)
  const inventory = inventoryRoutes(request)
  const eligible = [...inventory.routes, ...cookedRoutes]
  const required = requirementOrder(request)
  const recent = recentRecipeIds(request)
  const priceBasket = createBasketPricer(input.ingredients, request.prices ?? [], {
    costPriority: request.costPriority, recipes: request.recipeSnapshot, choices: request.packageChoices,
  })
  const cookDates = new Map(cookedRoutes.flatMap(({ batch, cookingStartsAt }) => batch && cookingStartsAt ? [[batch.batchId, localDateForInstant(cookingStartsAt, request.mealRequirements[0]?.timeZone ?? 'UTC')]] : []))
  const demandFor = (routes: RealizedRoute[]) => buildBatchGroceryDemand({
    recipes: request.recipeSnapshot, ingredients: input.ingredients,
    batches: routes.flatMap(({ batch }) => batch ? [batch] : []),
    scope: 'outstanding', pantry: request.pantry, includeOptional: false,
    batchDates: cookDates,
    ingredientSelections: routes.flatMap(({ batch, candidate }) => batch && candidate ? candidate.ingredientSelections.map((selection) => ({ batchId: batch.batchId, ...selection })) : []),
  })
  const basketPenalty = (routes: RealizedRoute[]) => {
    if (!request.prices?.length) return 0
    const priced = priceBasket(demandFor(routes))
    if (!request.costPriority) return Math.min(4_000, priced.checkout * 65 + priced.perishableRemainderValue * 30 + priced.unpriced * 120)
    const dollars = { low: 65, balanced: 160, high: 320 }[request.costPriority]
    return priced.checkout * dollars + priced.perishableRemainderValue * dollars * 0.45 + priced.unpriced * dollars
  }
  const routesByRequirement = new Map(required.map(({ mealRequirementId }) => [mealRequirementId, eligible.filter(({ allocations }) => allocations.some((allocation) => allocation.mealRequirementId === mealRequirementId))]))
  let nodesVisited = 0
  let best: SearchState = { routes: [], covered: new Set() }
  let bestScore = planScore(request, [], recent)
  let exhausted = false
  let completeSolutionsEvaluated = 0
  let completeSolutionLimitReached = false
  let backtrackCount = 0

  // Find one feasible complete plan before ranking alternatives. Use the most
  // constrained open meal first and no ranking shortlist or pricing in this pass.
  // This avoids spending the ranking budget on permutations of easy dinners.
  let feasibilityNodes = 0
  const findComplete = (state: SearchState): SearchState | null => {
    if (++feasibilityNodes > Math.max(2_000, options.maxSearchNodes)) return null
    const open = required.filter(({ mealRequirementId }) => !state.covered.has(mealRequirementId))
    if (!open.length) return state
    const next = open.map(({ mealRequirementId }) => (routesByRequirement.get(mealRequirementId) ?? [])
      .filter((route) => routeCompatible(request, route, state))).sort((a, b) => a.length - b.length)[0]
    const candidates = next.map((route) => ({ route, score: routeOrderingScore(request, route, state, recent) }))
      .sort((a, b) => b.route.allocations.length - a.route.allocations.length || b.score - a.score || a.route.routeId.localeCompare(b.route.routeId))
    for (const { route } of candidates) {
      const found = findComplete({ routes: [...state.routes, route], covered: new Set([...state.covered, ...route.allocations.map(({ mealRequirementId }) => mealRequirementId)]) })
      if (found) return found
      if (feasibilityNodes > Math.max(2_000, options.maxSearchNodes)) break
    }
    return null
  }
  if (request.practicalPrep && required.every(({ mealRequirementId }) => routesByRequirement.get(mealRequirementId)?.length)) {
    const complete = findComplete(best)
    if (complete) {
      best = complete
      bestScore = planScore(request, complete.routes, recent, basketPenalty(complete.routes))
    }
  }

  const visit = (state: SearchState, solutionLimit = options.maxCompleteSolutions) => {
    if (nodesVisited >= options.maxSearchNodes) { exhausted = true; return }
    nodesVisited += 1
    const score = planScore(request, state.routes, recent)
    if (score.coveredRequirements >= bestScore.coveredRequirements) score.total -= basketPenalty(state.routes)
    if (score.coveredRequirements > bestScore.coveredRequirements || (score.coveredRequirements === bestScore.coveredRequirements && (score.total > bestScore.total || (score.total === bestScore.total && state.routes.map(({ routeId }) => routeId).join('|') < best.routes.map(({ routeId }) => routeId).join('|'))))) {
      best = { routes: [...state.routes], covered: new Set(state.covered) }
      bestScore = score
    }
    const next = required.find(({ mealRequirementId }) => !state.covered.has(mealRequirementId))
    if (!next) {
      if (score.coveredRequirements === required.length) {
        completeSolutionsEvaluated += 1
        if (completeSolutionsEvaluated >= options.maxCompleteSolutions) completeSolutionLimitReached = true
      }
      return
    }
    const choices = (routesByRequirement.get(next.mealRequirementId) ?? [])
      .filter((route) => routeCompatible(request, route, state))
      .map((route) => ({ route, ordering: routeOrderingScore(request, route, state, recent) }))
      .sort((left, right) => right.ordering - left.ordering || left.route.routeId.localeCompare(right.route.routeId))
      .slice(0, options.maxOptionsPerRequirement)
    if (request.prices?.length && choices.length > 1) {
      for (const choice of choices) choice.ordering -= basketPenalty([...state.routes, choice.route])
      choices.sort((left, right) => right.ordering - left.ordering || left.route.routeId.localeCompare(right.route.routeId))
    }
    // A household draft should compare different opening batches within the
    // same search budget instead of spending it on permutations of the last meal.
    const opening = state.covered.size === 0 && request.practicalPrep && choices.length > 1
    const solutionsPerOpening = opening ? Math.ceil(options.maxCompleteSolutions / choices.length) : null
    for (const { route } of choices) {
      const covered = new Set(state.covered)
      route.allocations.forEach(({ mealRequirementId }) => covered.add(mealRequirementId))
      const branchLimit = solutionsPerOpening ? Math.min(solutionLimit, completeSolutionsEvaluated + solutionsPerOpening) : solutionLimit
      visit({ routes: [...state.routes, route], covered }, branchLimit)
      if (completeSolutionLimitReached || completeSolutionsEvaluated >= solutionLimit || nodesVisited >= options.maxSearchNodes) return
      backtrackCount += 1
    }
    visit({ routes: state.routes, covered: new Set([...state.covered, next.mealRequirementId]) }, solutionLimit)
  }
  visit({ routes: [], covered: new Set() })
  if (nodesVisited >= options.maxSearchNodes) exhausted = true

  const selectedRouteByRequirement = new Map<string, RealizedRoute>()
  best.routes.forEach((route) => route.allocations.forEach(({ mealRequirementId }) => selectedRouteByRequirement.set(mealRequirementId, route)))
  const allocations = best.routes.flatMap(({ allocations: routeAllocations }) => routeAllocations)
  const allocationByRequirement = new Map(allocations.map((allocation) => [allocation.mealRequirementId, allocation]))
  const batches = best.routes.map(({ batch }) => batch).filter((batch): batch is Batch => batch !== null)
  const groceryDemand = demandFor(best.routes)
  const shoppingReadiness = { status: groceryDemand.lines.some(({ unresolved }) => unresolved) || groceryDemand.uncertainties.length ? 'review-needed' as const : 'ready' as const, unresolvedLineCount: groceryDemand.lines.filter(({ unresolved }) => unresolved).length, uncertaintyCount: groceryDemand.uncertainties.length, pricesAvailable: Boolean(request.prices?.length && groceryDemand.lines.length > priceBasket(groceryDemand).unpriced) }
  const rejectedAlternatives = enumerated.filter(({ feasibility }) => feasibility.status !== 'eligible').slice(0, 50).map((route) => ({
    routeId: route.routeId,
    recipeId: route.candidate.recipeId,
    recipeRevisionId: route.candidate.recipeRevisionId,
    mealRequirementIds: route.candidate.allocations.map(({ mealRequirementId }) => mealRequirementId),
    status: route.feasibility.status as 'rejected' | 'review-needed',
    reasons: route.feasibility.reasons,
  }))
  const selectedRouteIds = new Set(best.routes.map(({ routeId }) => routeId))
  const unselectedEligibleAlternatives = cookedRoutes.filter(({ routeId }) => !selectedRouteIds.has(routeId)).slice(0, 50).map((route) => ({
    routeId: route.routeId,
    recipeId: route.recipeId,
    recipeRevisionId: route.recipeRevisionId,
    mealRequirementIds: route.allocations.map(({ mealRequirementId }) => mealRequirementId),
    reason: route.allocations.some(({ mealRequirementId }) => selectedRouteByRequirement.has(mealRequirementId))
      ? 'slot-already-covered' as const
      : best.routes.some((selected) => overlaps(route, selected)) ? 'cooking-conflict' as const : 'lower-score' as const,
  }))
  const unmetRequirements = required.filter(({ mealRequirementId }) => !selectedRouteByRequirement.has(mealRequirementId)).map((requirement) => {
    const blockers = new Map<string, number>()
    enumerated.filter(({ candidate }) => candidate.allocations.some(({ mealRequirementId }) => mealRequirementId === requirement.mealRequirementId)).forEach(({ feasibility }) => feasibility.reasons.forEach(({ code }) => blockers.set(code, (blockers.get(code) ?? 0) + 1)))
    eligible.filter(({ allocations: routeAllocations }) => routeAllocations.some(({ mealRequirementId }) => mealRequirementId === requirement.mealRequirementId)).forEach((route) => {
      const code = routeIncompatibility(request, route, best)
      if (code) blockers.set(code, (blockers.get(code) ?? 0) + 1)
    })
    inventory.blockers.get(requirement.mealRequirementId)?.forEach((code) => blockers.set(code, (blockers.get(code) ?? 0) + 1))
    if (routeLimitReached) blockers.set('route-enumeration-limit-reached', 1)
    if (!blockers.size) {
      const hasEligibleRoute = Boolean(routesByRequirement.get(requirement.mealRequirementId)?.length)
      const storedLunch = requirement.meal === 'lunch' && !requirement.constraints.allowLunchCooking
      const hasReviewedService = request.recipeSnapshot.some((recipe) =>
        recipe.suitability.storageModes.length &&
        (recipe.mealRoles.primary.includes('lunch') || recipe.mealRoles.primary.includes('dinner')) &&
        !requirement.constraints.avoidRecipeIds.includes(recipe.identity.recipeId) &&
        (['refrigerated-leftover', 'frozen-leftover'] as const).some((service) =>
          inventoryServiceAllowed(request, recipe.identity.recipeId, recipe.identity.revisionId, requirement, service)))
      blockers.set(!hasEligibleRoute && storedLunch
        ? hasReviewedService ? 'no-reviewed-lunch-fits-window' : 'no-reviewed-stored-lunch'
        : hasEligibleRoute && (exhausted || feasibilityNodes > Math.max(2_000, options.maxSearchNodes)) ? 'search-limit-exhausted' : 'no-eligible-route', 1)
    }
    return { mealRequirementId: requirement.mealRequirementId, blockers: [...blockers].map(([code, count]) => ({ code, count })).sort((left, right) => right.count - left.count || left.code.localeCompare(right.code)) }
  })
  const complete = unmetRequirements.length === 0
  return weekDraftSchema.parse({
    schemaVersion: 1,
    proposalId: `proposal-${request.requestId.replace(/^planning-request-/, '')}`,
    requestId: request.requestId,
    status: complete ? 'complete' : 'incomplete',
    search: { bounded: true, nodesVisited: Math.max(1, nodesVisited), nodeLimit: options.maxSearchNodes, routeLimit: options.maxRoutes, routeLimitReached, enumeratedRouteCount: enumerated.length, eligibleRouteCount: eligible.length, completeSolutionsEvaluated, completeSolutionLimit: options.maxCompleteSolutions, backtrackCount, exhausted },
    score: planScore(request, best.routes, recent, basketPenalty(best.routes)),
    selectedRoutes: best.routes.map((route) => ({ routeId: route.routeId, pattern: route.pattern, candidateId: route.candidate?.candidateId ?? null, recipeId: route.recipeId, recipeRevisionId: route.recipeRevisionId, mealRequirementIds: route.allocations.map(({ mealRequirementId }) => mealRequirementId), cookingStartsAt: route.cookingStartsAt, expectedReadyAt: route.expectedReadyAt, cookingWindowId: route.cookingWindowId, activeMinutes: route.activeMinutes, preparedFoodLotId: route.preparedFoodLotId, ingredientSelections: route.candidate?.ingredientSelections ?? [], explanations: selectedRouteExplanation(request, route) })),
    meals: request.mealRequirements.map((requirement) => {
      if (requirement.status === 'skipped') return { mealRequirementId: requirement.mealRequirementId, date: requirement.date, meal: requirement.meal, requestedPortions: requirement.requestedPortions, status: 'skipped', recipeId: null, recipeRevisionId: null, allocationId: null, service: null, routeId: null }
      const route = selectedRouteByRequirement.get(requirement.mealRequirementId)
      const allocation = allocationByRequirement.get(requirement.mealRequirementId)
      return { mealRequirementId: requirement.mealRequirementId, date: requirement.date, meal: requirement.meal, requestedPortions: requirement.requestedPortions, status: route ? 'planned' : 'unmet', recipeId: route?.recipeId ?? null, recipeRevisionId: route?.recipeRevisionId ?? null, allocationId: allocation?.allocationId ?? null, service: allocation?.service ?? null, routeId: route?.routeId ?? null }
    }),
    cookEvents: best.routes.map(({ cookEvent }) => cookEvent).filter((event): event is CookEvent => event !== null),
    batches,
    allocations,
    groceryDemand,
    shoppingReadiness,
    explanations: [
      { code: complete ? 'complete-week' : 'incomplete-week', message: complete ? 'Every non-skipped requirement has one feasible allocation.' : `${unmetRequirements.length} requirement(s) remain explicitly unmet.`, entityIds: [request.requestId] },
      { code: 'score-priority', message: 'Completion, explicit household acceptability, and dinner variety precede effort, repeats, pantry reuse, and waste; dislikes are penalties, unknown preferences receive no positive score, and consecutive identical dinners receive an extra penalty.', entityIds: [request.requestId] },
      { code: 'grocery-once-per-batch', message: 'Grocery demand is derived once from each selected cooking batch; leftover allocations add no duplicate demand.', entityIds: batches.map(({ batchId }) => batchId) },
    ],
    rejectedAlternatives,
    unselectedEligibleAlternatives,
    unmetRequirements,
  })
}
