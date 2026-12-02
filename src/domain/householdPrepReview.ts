import { appStorage } from '../cloud/storage'
import { z } from 'zod'
import { officeServiceAssessmentSchema, type OfficeServiceAssessment } from './generatorV3'
import { recipeV3Schema, type RecipeV3 } from './recipeV3'
import type { PersonalRecipeInput, PersonalRecipeLibrary } from './personalRecipesV3'

export const STORAGE_GUIDANCE = 'https://ask.fsis.usda.gov/article/How-do-I-handle-leftovers-safely/'
export const FROZEN_GUIDANCE = 'https://ask.fsis.usda.gov/article/Can-you-reheat-leftovers-without-thawing-them-first'
export const RICE_GUIDANCE = 'https://www.food.gov.uk/print/pdf/node/4286'
const key = 'recipe-lab.household-prep-reviews.v1'
export const prepReviewSchema = z.object({
  recipeId: z.string().uuid(), revisionId: z.string(), reviewedAt: z.iso.datetime(),
  basis: z.enum(['editorial', 'household']).optional(),
  prep: z.boolean(), quality: z.enum(['good', 'acceptable', 'poor']),
  fridgeHours: z.number().int().min(0).max(96), freezer: z.boolean(),
  rice: z.boolean(), lunch: z.boolean(), lowOdor: z.boolean(), assembly: z.enum(['none', 'simple', 'intensive']),
  reheat: z.enum(['not-needed', 'suitable', 'unsuitable']),
  activeMinutes: z.number().int().min(0).max(60),
  elapsedMinutes: z.number().int().min(0).max(120),
  instructions: z.string().trim().min(10).max(240),
}).superRefine((review, ctx) => {
  if (review.rice && (review.fridgeHours > 24 || review.freezer)) ctx.addIssue({ code: 'custom', message: 'Cooked rice uses a maximum 24-hour refrigerated window. This workflow does not schedule freezing rice.' })
  if (review.freezer && (review.reheat !== 'suitable' || review.elapsedMinutes === 0)) ctx.addIssue({ code: 'custom', message: 'Frozen portions need a tested reheat-from-frozen method and serving time.' })
  if (review.activeMinutes > review.elapsedMinutes || (review.reheat === 'suitable' && review.elapsedMinutes === 0)) ctx.addIssue({ code: 'custom', message: 'Enter realistic serving times, including reheating. Elapsed time must cover active time.' })
  if (review.prep && review.quality === 'poor') ctx.addIssue({ code: 'custom', message: 'Make-ahead use needs acceptable or good leftover quality.' })
})
export type PrepReview = z.infer<typeof prepReviewSchema>
export function recipeContainsRice(recipe: Pick<RecipeV3, 'identity' | 'requirements'>) {
  const rice = /\b(?:rice\b(?!\s+(?:vinegar|flour|wine|paper|noodles|bran|oil|starch|syrup))|basmati|risotto)\b/i
  return rice.test(recipe.identity.title) || recipe.requirements.some(({ originalText }) => rice.test(originalText))
}

export function loadPrepReviews(): PrepReview[] {
  try { return prepReviewSchema.array().parse(JSON.parse(appStorage().getItem(key) ?? '[]')) } catch { return [] }
}

export function savePrepReviews(reviews: PrepReview[]) {
  const parsed = prepReviewSchema.array().parse(reviews)
  const revisions = new Set(parsed.map(({ recipeId, revisionId }) => `${recipeId}:${revisionId}`))
  appStorage().setItem(key, JSON.stringify([...loadPrepReviews().filter(({ recipeId, revisionId }) => !revisions.has(`${recipeId}:${revisionId}`)), ...parsed]))
}

function handlingFingerprint(input: PersonalRecipeInput) {
  return JSON.stringify([
    input.title, input.sourceUrl, input.activeMinutes, input.totalMinutes, input.reportedTimes, input.storageNotes, input.notes, input.mealRoles,
    input.ingredients.map(({ ingredientId, variantId, amount, unit, optional, preparation, originalText }) =>
      [ingredientId, variantId, amount, unit, optional, preparation || null, originalText || null]),
  ])
}

/** A new nutrition or portion record does not by itself invalidate an existing handling review. */
export function resolvePrepReviews(library: PersonalRecipeLibrary, reviews: PrepReview[]): PrepReview[] {
  return library.recipes.flatMap((record) => {
    const active = record.revisions.find(({ recipe }) => recipe.identity.revisionId === record.activeRevisionId)
    if (!active) return []
    const records = reviews.filter(({ recipeId }) => recipeId === record.personalRecipeId)
    const direct = records.find(({ revisionId }) => revisionId === record.activeRevisionId)
    if (direct) return [direct]
    const fingerprint = handlingFingerprint(active.input)
    const revisions = new Set(record.revisions.filter(({ input }) => handlingFingerprint(input) === fingerprint).map(({ recipe }) => recipe.identity.revisionId))
    const prior = records.filter(({ revisionId }) => revisions.has(revisionId)).sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt))[0]
    return prior ? [{ ...prior, revisionId: record.activeRevisionId }] : []
  })
}

/** Overlay exact private revisions. Public source records and fresh-use revisions stay immutable. */
export function applyHouseholdPrepReviews(recipes: RecipeV3[], reviews: PrepReview[]) {
  const assessments: OfficeServiceAssessment[] = []
  const excludedLunchIds: string[] = []
  const reviewed = recipes.map((base) => {
    const record = reviews.find(({ recipeId, revisionId }) => recipeId === base.identity.recipeId && revisionId === base.identity.revisionId)
    if (!record) return base
    const validated = prepReviewSchema.safeParse({ ...record, rice: record.rice || recipeContainsRice(base) })
    if (!validated.success) return base
    const review = validated.data
    if (!review.lunch) excludedLunchIds.push(review.recipeId)
    const recipe = structuredClone(base)
    const stamp = review.reviewedAt.replace(/\D/g, '')
    recipe.identity.revisionId += `-prep-${stamp}`
    const evidenceId = `evidence-household-prep-${review.recipeId}-${stamp}`
    const policyId = `evidence-household-storage-${review.recipeId}-${stamp}`
    const known = <T>(value: T) => ({ value, confidence: 'reviewed' as const, evidenceIds: [evidenceId], unknownReason: null })
    recipe.source.evidence.push(
      { evidenceId, kind: review.basis === 'editorial' ? 'editorial-judgment' : 'user-entered', sourceUrl: null, capturedAt: review.reviewedAt, sourceLabel: review.basis === 'editorial' ? 'Conservative handling and service assessment' : 'Household handling and service review', confidence: 'reviewed', reviewerNote: review.instructions },
      { evidenceId: policyId, kind: 'food-safety-policy', sourceUrl: review.rice ? RICE_GUIDANCE : STORAGE_GUIDANCE, capturedAt: review.reviewedAt, sourceLabel: 'General food-storage guidance', confidence: 'reported', reviewerNote: 'General guidance sets a ceiling. The separate recipe assessment documents applicable handling.' },
    )
    const storageModes: RecipeV3['suitability']['storageModes'] = []
    if (review.fridgeHours) storageModes.push({ mode: 'refrigerated', maxDurationHours: review.fridgeHours, confidence: 'reviewed', evidenceIds: [evidenceId, policyId] })
    if (review.freezer) storageModes.push({ mode: 'frozen', maxDurationHours: 168, confidence: 'reviewed', evidenceIds: [evidenceId, policyId] })
    recipe.suitability = {
      ...recipe.suitability, reviewState: 'editor-reviewed',
      prepareAhead: known(review.prep ? 'yes' : 'no'), leftoverQuality: known(review.quality), storageModes,
      thawRequired: review.freezer ? known(false) : recipe.suitability.thawRequired,
      reheatMethod: review.reheat === 'suitable' ? known(review.instructions) : recipe.suitability.reheatMethod,
      notes: [review.instructions, ...(review.rice ? ['Cool rice quickly, within one hour. Refrigerate and use within 24 hours. Reheat once only.'] : []), ...(review.freezer ? ['Frozen planning is bounded to this week. Reheat directly from frozen using the household’s tested method.'] : [])],
    }
    const services = storageModes.map(({ mode }) => mode === 'refrigerated' ? 'refrigerated-leftover' as const : 'frozen-leftover' as const)
    if (services.length) {
      assessments.push(officeServiceAssessmentSchema.parse({
        assessmentId: `service-assessment-household-${review.recipeId}`,
        assessmentRevisionId: `service-assessment-revision-household-${review.recipeId}-${stamp}`,
        recipeId: review.recipeId, recipeRevisionId: recipe.identity.revisionId, reviewedAt: review.reviewedAt,
        applicableServices: services,
        evidence: [{ evidenceId, kind: 'editorial-judgment', capturedAt: review.reviewedAt, reviewerNote: review.instructions, claims: ['assembly', 'reheating', 'odor', 'rice-based', 'active-minutes', 'elapsed-minutes'] }],
        assembly: known(review.assembly), reheating: known(review.reheat), riceBased: known(review.rice),
        odor: known(review.lowOdor ? 'low' : 'intrusive'),
        activeMinutes: known(review.activeMinutes), elapsedMinutes: known(review.elapsedMinutes),
      }))
    }
    return recipeV3Schema.parse(recipe)
  })
  return { recipes: reviewed, assessments, excludedLunchIds }
}
