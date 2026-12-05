import { WORKSPACE_MEAL_FEEDBACK_KEY } from './workspaceKeys'
import { PRODUCT_METADATA_KEY, productMetadataSchema } from './barcode'
import { recipePhotosKey } from '../cloud/storage'
import { recipePhotosSchema } from '../cloud/recipePhotos'
import { curationKey, personalNotesKey } from '../cloud/storage'
import { curationSchema, recipeNotesSchema } from './recipeNotes'
import { z } from 'zod'
import { PERSONAL_DATA_KEY, importPersonalData } from './personalData'
import { PERSONAL_DATA_V3_KEY, personalDataV3Schema } from './personalDataV3'
import { PERSONAL_RECIPE_IMPORT_PENDING_KEY, PERSONAL_RECIPE_STORAGE_KEY, personalRecipeLibrarySchema } from './personalRecipesV3'
import { ACCEPTED_WEEK_PLAN_KEY, ACCEPTED_WEEK_PLAN_PENDING_KEY, acceptedWeekPlanEnvelopeSchema, acceptedWeekPlanFingerprint } from './weekDraftAcceptanceV3'
import { WEEKLY_OPERATIONS_KEY, mealFeedbackSchema, weeklyOperationsSchema } from './weeklyOperations'
import { LOCAL_PRICES_KEY, priceRecordsSchema } from './basketPricing'
import { prepReviewSchema } from './householdPrepReview'
import { settingsSchema, historySchema, feedbackSchema } from './householdPlanning'

const validatePlan = acceptedWeekPlanEnvelopeSchema.refine((plan) => plan.fingerprint === acceptedWeekPlanFingerprint(plan.current))
const validators: Record<string, (raw: string) => unknown> = {
  [PERSONAL_DATA_KEY]: (raw) => importPersonalData(raw),
  [PERSONAL_DATA_V3_KEY]: (raw) => personalDataV3Schema.parse(JSON.parse(raw)),
  [PERSONAL_RECIPE_STORAGE_KEY]: (raw) => personalRecipeLibrarySchema.parse(JSON.parse(raw)),
  [PERSONAL_RECIPE_IMPORT_PENDING_KEY]: (raw) => personalRecipeLibrarySchema.parse(JSON.parse(raw)),
  [ACCEPTED_WEEK_PLAN_KEY]: (raw) => validatePlan.parse(JSON.parse(raw)),
  [ACCEPTED_WEEK_PLAN_PENDING_KEY]: (raw) => validatePlan.parse(JSON.parse(raw)),
  [curationKey]: (raw) => curationSchema.parse(JSON.parse(raw)),
  [recipePhotosKey]: (raw) => recipePhotosSchema.parse(JSON.parse(raw)),
  [personalNotesKey]: (raw) => recipeNotesSchema.parse(JSON.parse(raw)),
  [WORKSPACE_MEAL_FEEDBACK_KEY]: (raw) => z.record(z.string(), mealFeedbackSchema).parse(JSON.parse(raw)),
  [PRODUCT_METADATA_KEY]: (raw) => productMetadataSchema.parse(JSON.parse(raw)),
  [WEEKLY_OPERATIONS_KEY]: (raw) => weeklyOperationsSchema.parse(JSON.parse(raw)),
  [LOCAL_PRICES_KEY]: (raw) => priceRecordsSchema.parse(JSON.parse(raw)),
  'recipe-lab.household-prep-reviews.v1': (raw) => prepReviewSchema.array().parse(JSON.parse(raw)),
  'recipe-lab.household-settings.v1': (raw) => settingsSchema.parse(JSON.parse(raw)),
  'recipe-lab.eating-history.v1': (raw) => historySchema.parse(JSON.parse(raw)),
  'recipe-lab.recipe-feedback.v1': (raw) => feedbackSchema.parse(JSON.parse(raw)),
  'recipe-lab.generated-grocery-checks.v1': (raw) => z.record(z.string(), z.boolean()).parse(JSON.parse(raw)),
  'recipe-lab.prep-checklist.v1': (raw) => z.array(z.string()).parse(JSON.parse(raw)),
}
const transferSchema = z.object({
  format: z.literal('recipe-lab-household'),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  records: z.record(z.string(), z.string()),
})
type HouseholdBackup = z.infer<typeof transferSchema>
type TransferStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function capture(storage: TransferStorage) {
  return Object.fromEntries(Object.keys(validators).flatMap((key) => {
    const raw = storage.getItem(key)
    return raw === null ? [] : [[key, raw]]
  }))
}

export function exportHousehold(storage: TransferStorage, exportedAt: string): string {
  return JSON.stringify(transferSchema.parse({ format: 'recipe-lab-household', version: 1, exportedAt, records: capture(storage) }), null, 2)
}

export function reviewHouseholdImport(storage: TransferStorage, raw: string) {
  const backup = transferSchema.parse(JSON.parse(raw))
  if (!Object.keys(backup.records).length) throw new Error('The backup contains no household data.')
  for (const [key, value] of Object.entries(backup.records)) {
    if (!Object.hasOwn(validators, key)) throw new Error(`Unsupported household record: ${key}.`)
    try { validators[key](value) } catch { throw new Error(`The backup contains an invalid household record: ${key}.`) }
  }
  const original = capture(storage)
  const conflicts = Object.keys(original).filter((key) => original[key] !== backup.records[key])
  return { backup, original, conflicts }
}

export function restoreHousehold(storage: TransferStorage, review: { backup: HouseholdBackup; original: Record<string, string> }, replace: boolean) {
  const current = reviewHouseholdImport(storage, JSON.stringify(review.backup))
  if (JSON.stringify(current.original) !== JSON.stringify(review.original)) throw new Error('This browser has changed since review. Reopen the backup to see the latest differences.')
  if (current.conflicts.length && !replace) throw new Error('Confirm the replacement after saving a backup of this browser.')
  const changed: string[] = []
  try {
    for (const key of Object.keys(validators)) {
      const before = current.original[key]
      const after = current.backup.records[key]
      if (before === after) continue
      if (after === undefined) storage.removeItem(key)
      else storage.setItem(key, after)
      changed.push(key)
    }
  } catch {
    try {
      for (const key of changed.reverse()) {
        const before = current.original[key]
        if (before === undefined) storage.removeItem(key)
        else storage.setItem(key, before)
      }
    } catch { throw new Error('The browser could not restore every prior record. Use your downloaded backup to recover it.') }
    throw new Error('Import failed. The browser restored its prior records.')
  }
}
