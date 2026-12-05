import { WORKSPACE_MEAL_FEEDBACK_KEY, WORKSPACE_SCOPE_KEY } from './workspaceKeys'
import { PRODUCT_METADATA_KEY, productMetadataSchema, productSchema } from './barcode'
import { z } from 'zod'
import { unitCodeSchema, type CanonicalIngredient } from './catalog'
import { pantryLotSchema, type PantryLot } from './personalData'
import { outputAmountSchema, localDateForInstant } from './planningV3'
import { buildBatchGroceryDemand, type BatchGroceryLine, type PantryAvailability } from './planningGroceryV3'
import type { AcceptedWeekPlan } from './weekDraftAcceptanceV3'
import { convertShoppingQuantity, purchaseVariant } from './packageSelection'

export const WEEKLY_OPERATIONS_KEY = 'recipe-lab.weekly-operations.v1'
const EPSILON = 1e-8
const positive = z.number().positive().finite()
const opinion = z.enum(['loved', 'liked', 'okay', 'disliked'])
export const mealFeedbackSchema = z.object({
  personA: opinion.nullable(),
  personB: opinion.nullable(),
  notForLunch: z.boolean(),
  makeAgain: z.boolean(),
})
export type MealFeedback = z.infer<typeof mealFeedbackSchema>
export const emptyMealFeedback: MealFeedback = { personA: null, personB: null, notForLunch: false, makeAgain: false }
const cookedSchema = z.object({
  title: z.string(),
  recipeId: z.string().uuid(),
  revisionId: z.string(),
  completedAt: z.iso.datetime(),
  output: outputAmountSchema,
  storageStartedAt: z.iso.datetime().nullable(),
  refrigeratedUntil: z.iso.datetime().nullable(),
  frozen: z.object({ startedAt: z.iso.datetime(), until: z.iso.datetime(), amount: positive, discarded: z.number().nonnegative().finite() }).nullable(),
  notices: z.array(z.string()),
  discarded: z.number().nonnegative().finite(),
})
const eatenSchema = z.object({
  batchId: z.string(),
  service: z.enum(['fresh', 'refrigerated-leftover', 'frozen-leftover']),
  recipeId: z.string().uuid(),
  servedAt: z.iso.datetime(),
  portions: z.number().int().positive(),
  amount: positive,
  feedback: mealFeedbackSchema,
})
export const weeklyOperationsSchema = z.object({
  version: z.literal(1),
  pantry: z.array(pantryLotSchema).nullable(),
  products: z.record(z.string().regex(/^\d{8,14}$/), productSchema).optional(),
  purchases: z.record(z.string(), z.array(z.object({ lotId: z.string(), purchasedAt: z.iso.datetime(), amount: positive, unit: unitCodeSchema }))),
  cooked: z.record(z.string(), cookedSchema),
  eaten: z.record(z.string(), eatenSchema),
  packageChoices: z.record(z.string(), z.record(z.string(), z.string())).optional(),
}).superRefine(({ pantry, purchases, cooked, eaten }, context) => {
  const issue = (path: string[], message: string) => context.addIssue({ code: 'custom', path, message })
  if (pantry && new Set(pantry.map(({ id }) => id)).size !== pantry.length) issue(['pantry'], 'Pantry lot IDs must be unique')
  const receipts = Object.values(purchases).flat()
  if (new Set(receipts.map(({ lotId }) => lotId)).size !== receipts.length) issue(['purchases'], 'Purchase lot IDs must be unique')
  const consumed = new Map<string, { frozen: number; other: number }>()
  for (const meal of Object.values(eaten)) {
    const batch = cooked[meal.batchId]
    if (!batch || batch.recipeId !== meal.recipeId || Date.parse(meal.servedAt) < Date.parse(batch.completedAt)) {
      issue(['eaten'], 'Eaten meals must reference their actual cooking batch')
      continue
    }
    const total = consumed.get(meal.batchId) ?? { frozen: 0, other: 0 }
    total[meal.service === 'frozen-leftover' ? 'frozen' : 'other'] += meal.amount
    consumed.set(meal.batchId, total)
  }
  for (const [id, batch] of Object.entries(cooked)) {
    const usage = consumed.get(id) ?? { frozen: 0, other: 0 }
    const frozen = batch.frozen?.amount ?? 0
    if (usage.other + batch.discarded > batch.output.amount - frozen + EPSILON
      || usage.frozen + (batch.frozen?.discarded ?? 0) > frozen + EPSILON) {
      issue(['cooked', id], 'Used portions cannot exceed confirmed yield')
    }
  }
})
export type WeeklyOperations = z.infer<typeof weeklyOperationsSchema>
export const emptyWeeklyOperations = (): WeeklyOperations => ({ version: 1, pantry: null, purchases: {}, cooked: {}, eaten: {} })

export function loadWeeklyOperations(storage: Pick<Storage, 'getItem'> | null): WeeklyOperations {
  const raw = storage?.getItem(WEEKLY_OPERATIONS_KEY)
  const operations = raw ? weeklyOperationsSchema.parse(JSON.parse(raw)) : emptyWeeklyOperations()
  const privateFeedback = storage?.getItem(WORKSPACE_MEAL_FEEDBACK_KEY)
  if (privateFeedback && storage?.getItem(WORKSPACE_SCOPE_KEY)) {
    const reviews = z.record(z.string(), mealFeedbackSchema).parse(JSON.parse(privateFeedback))
    for (const [id, meal] of Object.entries(operations.eaten)) meal.feedback = reviews[id] ?? emptyMealFeedback
  }
  const metadata = storage?.getItem(PRODUCT_METADATA_KEY)
  if (!metadata) return operations
  const { products, lotBarcodes } = productMetadataSchema.parse(JSON.parse(metadata))
  return { ...operations, products, pantry: operations.pantry?.map(lot => {
    const barcode = lotBarcodes[lot.id]
    return barcode ? { ...lot, barcode } : lot
  }) ?? null }
}

export function updateWeeklyOperations(storage: Storage, update: (current: WeeklyOperations) => WeeklyOperations): WeeklyOperations {
  const next = weeklyOperationsSchema.parse(update(loadWeeklyOperations(storage)))
  const { products, ...operations } = next
  const lotBarcodes: Record<string, string> = {}
  const pantry = operations.pantry?.map(lot => {
    const { barcode, ...stock } = lot
    if (barcode) lotBarcodes[lot.id] = barcode
    return stock
  }) ?? null
  const writes = new Map<string, string>()
  let eaten = operations.eaten
  if (storage.getItem(WORKSPACE_SCOPE_KEY)) {
    const reviews: Record<string, MealFeedback> = {}
    eaten = {}
    for (const [id, meal] of Object.entries(operations.eaten)) {
      const review = meal.feedback
      if (review.personA || review.personB || review.makeAgain || review.notForLunch) reviews[id] = review
      eaten[id] = { ...meal, feedback: emptyMealFeedback }
    }
    if (Object.keys(reviews).length || storage.getItem(WORKSPACE_MEAL_FEEDBACK_KEY))
      writes.set(WORKSPACE_MEAL_FEEDBACK_KEY, JSON.stringify(reviews))
  }
  if (products || Object.keys(lotBarcodes).length) {
    writes.set(PRODUCT_METADATA_KEY, JSON.stringify(productMetadataSchema.parse({ version: 1, products: products ?? {}, lotBarcodes })))
  }
  writes.set(WEEKLY_OPERATIONS_KEY, JSON.stringify({ ...operations, pantry, eaten }))
  // CloudStorage flushes this synchronous batch in one transaction.
  const originals = new Map<string, string | null>()
  try {
    for (const [key, value] of writes) {
      originals.set(key, storage.getItem(key))
      storage.setItem(key, value)
    }
  } catch (error) {
    for (const [key, before] of originals) {
      if (before === null) storage.removeItem(key)
      else storage.setItem(key, before)
    }
    throw error
  }
  return next
}

export type UpdateWeeklyOperations = (update: (current: WeeklyOperations) => WeeklyOperations) => void
export const groceryPurchaseKey = (week: string, line: Pick<BatchGroceryLine, 'canonicalIngredientId' | 'variantId'>) => `${week}:${line.canonicalIngredientId}:${line.variantId}`
export function confirmGroceryPurchase(current: WeeklyOperations, original: PantryLot[], input: {
  week: string
  line: BatchGroceryLine
  amount: number
  bestBy: string | null
  purchasedAt: string
  expectedPurchases?: number
}): WeeklyOperations {
  const { week, line, amount, bestBy, purchasedAt } = input
  const key = groceryPurchaseKey(week, line)
  const receipts = current.purchases[key] ?? []
  if (receipts.length !== (input.expectedPurchases ?? 0)) throw new Error('This purchase was already confirmed. Review the grocery line before adding another.')
  const pantry = current.pantry ?? original
  const ids = new Set([...pantry.map(({ id }) => id), ...Object.values(current.purchases).flatMap((list) => list.map(({ lotId }) => lotId))])
  let index = ids.size + 1
  while (ids.has(`purchase-lot-${index}`)) index += 1
  const lot = pantryLotSchema.parse({
    id: `purchase-lot-${index}`, canonicalIngredientId: line.canonicalIngredientId, variantId: line.variantId,
    quantity: amount, unit: line.unit, bestBy, note: 'Confirmed grocery purchase',
  })
  return { ...current, pantry: [...pantry, lot], purchases: { ...current.purchases, [key]: [...receipts, { lotId: lot.id, purchasedAt, amount, unit: lot.unit }] } }
}

export function pantryAvailability(lots: PantryLot[], today: string): PantryAvailability[] {
  return lots.filter(({ bestBy }) => !bestBy || bestBy >= today).map((lot, index) => ({
    availabilityId: `availability-lot-${index + 1}`,
    canonicalIngredientId: lot.canonicalIngredientId,
    variantId: lot.variantId,
    confidence: 'confirmed-measured',
    quantity: { amount: lot.quantity, unit: lot.unit },
    bestBy: lot.bestBy,
  }))
}

export function outstandingShoppingDemand(plan: AcceptedWeekPlan, current: WeeklyOperations, pantry: PantryLot[], ingredients: CanonicalIngredient[], now: string) {
  const zone = plan.request.mealRequirements[0]?.timeZone ?? 'UTC'
  const today = localDateForInstant(now, zone)
  const routes = new Map(plan.draft.selectedRoutes.map((route) => [route.routeId.replace(/^route-/, 'batch-'), route]))
  const batches = plan.draft.batches.filter(({ batchId }) => !current.cooked[batchId])
  const times = new Map(plan.draft.cookEvents.map(({ batchId, intendedAt }) => [batchId, intendedAt]))
  const batchDates = new Map(batches.map(({ batchId }) => {
    const time = routes.get(batchId)?.cookingStartsAt ?? times.get(batchId)
    const date = time ? localDateForInstant(time, zone) : today
    return [batchId, date < today ? today : date]
  }))
  return buildBatchGroceryDemand({
    recipes: plan.request.recipeSnapshot, ingredients, batches, scope: 'outstanding',
    pantry: pantryAvailability(pantry, today), batchDates,
    ingredientSelections: batches.flatMap(({ batchId }) => (routes.get(batchId)?.ingredientSelections ?? []).map((selection) => ({ batchId, ...selection }))),
  })
}

function verifyPast(instant: string, now: string) {
  z.iso.datetime().parse(instant)
  if (Date.parse(instant) > Date.parse(now)) throw new Error('Record an actual time that has already happened.')
}

const orderedLots = (left: PantryLot, right: PantryLot) => (left.bestBy ?? '9999').localeCompare(right.bestBy ?? '9999') || left.id.localeCompare(right.id)

export function recordBatchPreparation(current: WeeklyOperations, original: PantryLot[], plan: AcceptedWeekPlan, ingredients: CanonicalIngredient[], input: {
  batchId: string; amount: number; completedAt: string; storageStartedAt: string | null; frozen?: { startedAt: string; amount: number }; now: string
}): WeeklyOperations {
  const { batchId, completedAt, storageStartedAt, now } = input
  if (current.cooked[batchId]) throw new Error('This batch was already prepared.')
  verifyPast(completedAt, now)
  const batch = plan.draft.batches.find((entry) => entry.batchId === batchId)
  const recipe = plan.request.recipeSnapshot.find(({ identity }) => identity.recipeId === batch?.recipeId && identity.revisionId === batch.recipeRevisionId)
  if (!batch || !recipe) throw new Error('The saved batch or recipe revision is missing.')
  const output = outputAmountSchema.parse({ ...batch.plannedOutput, amount: positive.parse(input.amount) })
  const storage = recipe.suitability.storageModes.find(({ mode, confidence, evidenceIds, maxDurationHours }) => mode === 'refrigerated' && ['reported', 'reviewed'].includes(confidence) && evidenceIds.length > 0 && maxDurationHours !== null)
  let refrigeratedUntil = null
  const notices: string[] = []
  if (storageStartedAt) {
    verifyPast(storageStartedAt, now)
    if (recipe.suitability.reviewState === 'unknown' || !storage) throw new Error('Refrigerated portions require a reviewed storage window for this recipe.')
    if (Date.parse(storageStartedAt) - Date.parse(completedAt) > 3_600_000) throw new Error('This log requires refrigeration within one hour of completion for stored service.')
    const start = Math.min(Date.parse(storageStartedAt), Date.parse(completedAt))
    refrigeratedUntil = new Date(start + storage.maxDurationHours! * 3_600_000).toISOString()
  }
  let frozen: WeeklyOperations['cooked'][string]['frozen'] = null
  if (input.frozen) {
    const { startedAt, amount } = input.frozen
    verifyPast(startedAt, now)
    const duration = Date.parse(startedAt) - Date.parse(completedAt)
    const mode = recipe.suitability.storageModes.find(({ mode }) => mode === 'frozen')
    const assessment = plan.request.serviceAssessments.find((entry) => entry.recipeId === batch.recipeId && entry.recipeRevisionId === batch.recipeRevisionId && entry.applicableServices.includes('frozen-leftover'))
    const reviewed = <T>(fact: { confidence: string; evidenceIds: string[]; value: T | null } | undefined) => Boolean(fact && fact.value !== null && ['reviewed', 'reported'].includes(fact.confidence) && fact.evidenceIds.length)
    if (recipe.suitability.reviewState === 'unknown' || !mode?.maxDurationHours || !reviewed({ ...mode, value: mode.maxDurationHours })
      || !reviewed(recipe.suitability.thawRequired) || recipe.suitability.thawRequired.value !== false
      || !reviewed(recipe.suitability.reheatMethod) || !reviewed(assessment?.reheating) || assessment?.reheating.value !== 'suitable') {
      throw new Error('Frozen portions require a reviewed storage window and a tested direct-from-frozen reheating method.')
    }
    if (duration < 0 || duration > 2 * 3_600_000) throw new Error('For this log, record freezing promptly, within two hours of preparation.')
    if (amount > output.amount || amount <= 0 || (output.kind === 'discrete-item' && !Number.isInteger(amount))) throw new Error('Enter the actual frozen yield, within the total prepared yield.')
    frozen = { startedAt, amount, until: new Date(Date.parse(startedAt) + mode.maxDurationHours * 3_600_000).toISOString(), discarded: 0 }
  }
  const plannedAmount = plan.draft.allocations.reduce((sum, allocation) => sum + (allocation.source.kind === 'planned-batch' && allocation.source.batchId === batchId ? allocation.amount.amount : 0), 0)
  if (output.amount < plannedAmount) notices.push('Actual yield is smaller than planned. Some meals may need a replacement.')
  const requirement = plan.request.mealRequirements.find((meal) => plan.draft.allocations.some((allocation) => allocation.mealRequirementId === meal.mealRequirementId && allocation.source.kind === 'planned-batch' && allocation.source.batchId === batchId))
  for (const allocation of plan.draft.allocations) {
    if (allocation.source.kind !== 'planned-batch' || allocation.source.batchId !== batchId) continue
    const meal = plan.request.mealRequirements.find(({ mealRequirementId }) => mealRequirementId === allocation.mealRequirementId)
    if (!meal?.intendedAt) continue
    const outsideWindow = allocation.service === 'refrigerated-leftover' && (!refrigeratedUntil || Date.parse(meal.intendedAt) > Date.parse(refrigeratedUntil) || (storageStartedAt && Date.parse(meal.intendedAt) < Date.parse(storageStartedAt)))
    const outsideFrozen = allocation.service === 'frozen-leftover' && (!frozen || Date.parse(meal.intendedAt) > Date.parse(frozen.until) || Date.parse(meal.intendedAt) < Date.parse(frozen.startedAt))
    if (Date.parse(meal.intendedAt) < Date.parse(completedAt) || outsideWindow || outsideFrozen) notices.push(`${meal.date} ${meal.meal} needs review because actual preparation or storage differs from the plan.`)
  }
  const cookDate = localDateForInstant(completedAt, requirement?.timeZone ?? plan.request.mealRequirements[0]?.timeZone ?? 'UTC')
  const receiptDates = new Map(Object.values(current.purchases).flatMap((receipts) =>
    receipts.map(({ lotId, purchasedAt }) => [lotId, Date.parse(purchasedAt)] as const),
  ))
  const catalog = new Map(ingredients.map((ingredient) => [ingredient.id, ingredient]))
  let pantry = [...(current.pantry ?? original)].sort(orderedLots)
  for (const line of plan.groceryProvenance.demand.lines) {
    const contributions = line.contributions.filter((entry) => entry.batchId === batchId)
    if (!contributions.length) continue
    const ingredient = catalog.get(line.canonicalIngredientId)
    const uncertain = contributions.some(({ amount, approximate }) => amount === null || approximate)
    if (!ingredient || uncertain) {
      notices.push(`${line.name}: quantity needs a manual pantry correction.`)
      continue
    }
    let needed = contributions.reduce((sum, entry) => sum + (entry.amount ?? 0), 0)
    pantry = pantry.flatMap((lot) => {
      if (needed < EPSILON || (receiptDates.get(lot.id) ?? -Infinity) > Date.parse(completedAt) || lot.canonicalIngredientId !== line.canonicalIngredientId ||
        purchaseVariant(lot.canonicalIngredientId, lot.variantId) !== purchaseVariant(line.canonicalIngredientId, line.variantId) ||
        (lot.bestBy && lot.bestBy < cookDate)) return [lot]
      try {
        const available = convertShoppingQuantity({ amount: lot.quantity, unit: lot.unit }, line.unit, line.canonicalIngredientId).amount
        const used = Math.min(needed, available)
        needed -= used
        if (available - used < EPSILON) return []
        const quantity = lot.quantity * (available - used) / available
        return [{ ...lot, quantity, note: lot.note.includes('Partial package') ? lot.note : `${lot.note ? `${lot.note.slice(0, 470)} · ` : ''}Partial package` }]
      } catch { return [lot] }
    })
    if (needed > EPSILON) notices.push(`${line.name}: ${Number(needed.toFixed(3))} ${line.unit} was outside tracked pantry stock.`)
  }
  return {
    ...current, pantry,
    cooked: { ...current.cooked, [batchId]: { title: recipe.identity.title, recipeId: batch.recipeId, revisionId: batch.recipeRevisionId, completedAt, output, storageStartedAt, refrigeratedUntil, frozen, notices, discarded: 0 } },
  }
}

export function remainingPrepared(current: WeeklyOperations, batchId: string, compartment: 'frozen' | 'other' = 'other'): number {
  const batch = current.cooked[batchId]
  if (!batch) return 0
  const frozen = compartment === 'frozen'
  const amount = frozen ? batch.frozen?.amount ?? 0 : batch.output.amount - (batch.frozen?.amount ?? 0)
  const discarded = frozen ? batch.frozen?.discarded ?? 0 : batch.discarded
  const consumed = Object.values(current.eaten).reduce((sum, meal) => sum + (meal.batchId === batchId && (meal.service === 'frozen-leftover') === frozen ? meal.amount : 0), 0)
  return Math.max(0, amount - discarded - consumed)
}

export function discardPrepared(current: WeeklyOperations, batchId: string, compartment: 'frozen' | 'other' = 'other'): WeeklyOperations {
  const batch = current.cooked[batchId]
  if (!batch) throw new Error('The prepared batch was not found.')
  const amount = remainingPrepared(current, batchId, compartment)
  const next = compartment === 'frozen' && batch.frozen
    ? { ...batch, frozen: { ...batch.frozen, discarded: batch.frozen.discarded + amount } }
    : { ...batch, discarded: batch.discarded + amount }
  return { ...current, cooked: { ...current.cooked, [batchId]: next } }
}

export function recordMealEaten(current: WeeklyOperations, plan: AcceptedWeekPlan, input: {
  requirementId: string; portions: number; servedAt: string; now: string
}): WeeklyOperations {
  const { requirementId, servedAt, now } = input
  if (current.eaten[requirementId]) throw new Error('This meal is already recorded.')
  verifyPast(servedAt, now)
  const meal = plan.draft.meals.find(({ mealRequirementId }) => mealRequirementId === requirementId)
  const requirement = plan.request.mealRequirements.find(({ mealRequirementId }) => mealRequirementId === requirementId)
  const allocation = plan.draft.allocations.find(({ allocationId }) => allocationId === meal?.allocationId)
  if (!meal?.recipeId || !allocation || !requirement) throw new Error('This meal has no saved recipe allocation.')
  if (localDateForInstant(servedAt, requirement.timeZone) !== requirement.date) throw new Error('Enter an eating time on the meal’s local calendar date.')
  const portions = z.number().int().min(1).max(allocation.mealPortionsSatisfied).parse(input.portions)
  const amount = allocation.amount.amount * portions / allocation.mealPortionsSatisfied
  if (allocation.amount.kind === 'discrete-item' && !Number.isInteger(amount)) throw new Error('This recipe uses whole prepared items. Record a number of portions that uses whole items.')
  if (allocation.source.kind !== 'planned-batch') throw new Error('This prepared inventory was reserved separately. Its consumption cannot be recorded here.')
  const batchId = allocation.source.batchId
  const cooked = current.cooked[batchId]
  if (!cooked || cooked.recipeId !== meal.recipeId || cooked.revisionId !== meal.recipeRevisionId) throw new Error('Confirm preparation for the exact batch first.')
  if (Date.parse(cooked.completedAt) > Date.parse(servedAt)) throw new Error('The meal cannot be eaten before the batch was prepared.')
  if (allocation.service === 'fresh' && localDateForInstant(cooked.completedAt, requirement.timeZone) !== requirement.date) throw new Error('Fresh meals must be cooked on the meal’s local date.')
  if (allocation.service === 'frozen-leftover' && (!cooked.frozen || Date.parse(servedAt) < Date.parse(cooked.frozen.startedAt) || Date.parse(servedAt) > Date.parse(cooked.frozen.until))) throw new Error('This meal falls outside the confirmed, reviewed frozen window.')
  if (allocation.service === 'refrigerated-leftover' && (!cooked.storageStartedAt || !cooked.refrigeratedUntil || Date.parse(servedAt) < Date.parse(cooked.storageStartedAt) || Date.parse(servedAt) > Date.parse(cooked.refrigeratedUntil))) throw new Error('This meal falls outside the confirmed, reviewed refrigerated window.')
  if (amount > remainingPrepared(current, batchId, allocation.service === 'frozen-leftover' ? 'frozen' : 'other') + EPSILON) throw new Error('The batch has too few remaining portions. Replace the meal or record fewer portions.')
  return { ...current, eaten: { ...current.eaten, [requirementId]: { batchId, service: allocation.service, recipeId: meal.recipeId, servedAt, portions, amount, feedback: emptyMealFeedback } } }
}

export function recordMealFeedback(current: WeeklyOperations, requirementId: string, feedback: MealFeedback): WeeklyOperations {
  const meal = current.eaten[requirementId]
  if (!meal) throw new Error('Confirm that the meal was eaten first.')
  return { ...current, eaten: { ...current.eaten, [requirementId]: { ...meal, feedback: mealFeedbackSchema.parse(feedback) } } }
}

export function cookingProgressChanges(current: WeeklyOperations, plan: AcceptedWeekPlan, next: AcceptedWeekPlan): boolean {
  return plan.draft.meals.some((meal) => {
    const allocation = plan.draft.allocations.find(({ allocationId }) => allocationId === meal.allocationId)
    if (!current.eaten[meal.mealRequirementId] && !(allocation?.source.kind === 'planned-batch' && current.cooked[allocation.source.batchId])) return false
    const replacement = next.draft.meals.find(({ mealRequirementId }) => mealRequirementId === meal.mealRequirementId)
    return meal.allocationId !== replacement?.allocationId || meal.requestedPortions !== replacement.requestedPortions || meal.recipeRevisionId !== replacement.recipeRevisionId
  })
}
