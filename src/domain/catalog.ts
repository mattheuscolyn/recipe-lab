import { z } from 'zod'

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}-[a-z0-9-]+$`), `Expected a ${prefix}- identifier`)
const text = (label: string, max = 240) => z.string().trim().min(1, `${label} is required`).max(max)

export const unitCodeSchema = z.enum(['g', 'kg', 'oz_mass', 'lb', 'ml', 'l', 'fl_oz', 'tsp', 'tbsp', 'cup', 'item', 'clove', 'head', 'can', 'pinch'])
export const dimensionSchema = z.enum(['mass', 'volume', 'count'])
export type UnitCode = z.infer<typeof unitCodeSchema>
export type Dimension = z.infer<typeof dimensionSchema>

export const quantitySchema = z.object({
  amount: z.number().positive().finite(),
  unit: unitCodeSchema,
  approximate: z.boolean().default(false),
})

export const quantityRangeSchema = z.object({
  min: z.number().positive().finite(),
  max: z.number().positive().finite(),
  unit: unitCodeSchema,
}).refine(({ min, max }) => max >= min, { message: 'Range maximum must be at least its minimum', path: ['max'] })

export const canonicalIngredientSchema = z.object({
  id: id('ingredient'),
  displayName: text('Display name', 100),
  aliases: z.array(text('Alias', 100)).default([]),
  baseUnit: unitCodeSchema,
  retired: z.boolean().optional(),
  variants: z.array(z.object({ id: id('variant'), label: text('Variant label', 100), form: text('Variant form', 80), recipeUnit: unitCodeSchema.optional() })).min(1),
}).superRefine((ingredient, context) => {
  const normalized = [ingredient.displayName, ...ingredient.aliases].map((value) => value.toLowerCase())
  if (new Set(normalized).size !== normalized.length) context.addIssue({ code: 'custom', path: ['aliases'], message: 'Aliases must be unique and may not repeat the display name' })
  if (new Set(ingredient.variants.map(({ id: variantId }) => variantId)).size !== ingredient.variants.length) context.addIssue({ code: 'custom', path: ['variants'], message: 'Variant ids must be unique' })
})

export const recipeRequirementSchema = z.object({
  id: id('requirement'),
  sourceLineId: id('source-line'),
  originalText: text('Original source line', 300),
  quantity: quantitySchema.nullable(),
  sourceQuantity: quantitySchema.nullable().default(null),
  nonQuantified: z.enum(['to-taste', 'as-needed', 'for-serving']).nullable().default(null),
  canonicalIngredientId: id('ingredient'),
  variantId: id('variant'),
  preparation: text('Preparation', 160).nullable().default(null),
  optional: z.boolean().default(false),
  confidence: z.enum(['reviewed', 'needs-review']),
  reviewNote: text('Review note', 240).nullable().default(null),
  sourceRange: quantityRangeSchema.nullable().default(null),
  alternatives: z.array(z.object({
    label: text('Alternative label', 160),
    canonicalIngredientId: id('ingredient'),
    variantId: id('variant'),
    quantity: quantitySchema.nullable(),
  })).default([]),
  sourcePackage: z.object({
    count: z.number().int().positive(),
    netQuantityEach: quantitySchema,
    usableQuantityEach: quantitySchema.nullable(),
    yieldAssumption: text('Yield assumption', 240).nullable(),
  }).nullable().default(null),
}).superRefine((line, context) => {
  if ((line.quantity === null) === (line.nonQuantified === null)) context.addIssue({ code: 'custom', path: ['quantity'], message: 'Provide exactly one of quantity or nonQuantified' })
  if (line.confidence === 'needs-review' && !line.reviewNote) context.addIssue({ code: 'custom', path: ['reviewNote'], message: 'Ambiguous requirements need a review note' })
  if (line.sourceRange && (!line.quantity || !line.quantity.approximate)) context.addIssue({ code: 'custom', path: ['sourceRange'], message: 'A preserved range needs an approximate planning quantity' })
  if (line.sourcePackage?.usableQuantityEach && !line.sourcePackage.yieldAssumption) context.addIssue({ code: 'custom', path: ['sourcePackage', 'yieldAssumption'], message: 'Derived usable quantity needs an explicit yield assumption' })
})

export const sourceSchema = z.object({
  publisher: text('Publisher', 120), author: text('Author', 120).nullable(), url: z.url(), checkedAt: z.iso.date(), selectionRationale: text('Selection rationale', 300),
  rating: z.number().min(0).max(5).nullable(), reviewCount: z.number().int().nonnegative().nullable(),
  reportedTiming: text('Reported timing', 100).optional(),
  nutritionPerServing: z.array(z.object({
    name: z.enum(['Calories', 'Carbohydrates', 'Sugar', 'Protein', 'Fat', 'Fiber', 'Sodium', 'Cholesterol']),
    amount: z.number().finite().nonnegative(),
    unit: z.enum(['g', 'mg', 'kcal']),
  })).min(1).optional(),
  reuse: z.discriminatedUnion('policy', [
    z.object({ policy: z.literal('canada-noncommercial'), termsUrl: z.literal('https://www.canada.ca/en/transparency/terms.html'), snapshotUrl: z.url() }),
    z.object({ policy: z.literal('cc-by-sa-4.0'), termsUrl: z.literal('https://en.wikibooks.org/wiki/Wikibooks:Copyrights'), licenseUrl: z.literal('https://creativecommons.org/licenses/by-sa/4.0/'), snapshotUrl: z.string().regex(/^https:\/\/en\.wikibooks\.org\/w\/index\.php\?oldid=\d+$/) }),
  ]).optional(),
})

export const recipeV2Schema = z.object({
  schemaVersion: z.literal(2), id: z.string().uuid(), slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), title: text('Title', 120), description: text('Description', 280), emoji: text('Emoji', 8),
  category: z.enum(['Breakfast', 'Lunch', 'Dinner', 'Dessert', 'Snack']), cuisine: text('Cuisine', 80), tags: z.array(text('Tag', 30)).min(1),
  yield: z.object({
    source: z.object({
      kind: z.enum(['meal-servings', 'countable-output']),
      amount: z.number().positive().nullable(),
      range: z.object({ min: z.number().positive(), max: z.number().positive() }).nullable(),
      unit: text('Yield unit', 40),
      label: text('Yield label', 100),
    }).superRefine((sourceYield, context) => {
      if ((sourceYield.amount === null) === (sourceYield.range === null)) context.addIssue({ code: 'custom', path: ['amount'], message: 'Provide exactly one source yield amount or range' })
      if (sourceYield.range && sourceYield.range.max < sourceYield.range.min) context.addIssue({ code: 'custom', path: ['range', 'max'], message: 'Yield range maximum must be at least its minimum' })
    }),
    planningServings: z.object({
      default: z.number().positive(),
      range: z.object({ min: z.number().positive(), max: z.number().positive() }).nullable(),
      assumption: text('Planning assumption', 240).nullable(),
    }),
  }),
  times: z.object({ prepMinutes: z.number().int().nonnegative().nullable(), cookMinutes: z.number().int().nonnegative().nullable(), totalMinutes: z.number().int().positive() }),
  requirements: z.array(recipeRequirementSchema).min(1), methodSummary: z.array(text('Method step', 420)).min(1).max(12), source: sourceSchema,
  review: z.object({ status: z.enum(['source-reviewed', 'kitchen-tested']), reviewedAt: z.iso.date(), ingredientCompletenessReviewed: z.literal(true), methodIndependentlyWritten: z.literal(true) }),
}).superRefine((recipe, context) => {
  if (recipe.times.totalMinutes < (recipe.times.prepMinutes ?? 0) + (recipe.times.cookMinutes ?? 0)) context.addIssue({ code: 'custom', path: ['times', 'totalMinutes'], message: 'Total time cannot be shorter than the reported components' })
  if (new Set(recipe.requirements.map(({ id: requirementId }) => requirementId)).size !== recipe.requirements.length) context.addIssue({ code: 'custom', path: ['requirements'], message: 'Requirement ids must be unique' })
})

export const packageOfferSchema = z.object({
  id: id('offer'), canonicalIngredientId: id('ingredient'), variantId: id('variant'), packageQuantity: quantitySchema,
  usableYield: quantitySchema.nullable().default(null), conversionNote: text('Conversion note', 240).nullable().default(null), totalPrice: z.number().nonnegative(), currency: z.literal('USD'), retailer: text('Retailer', 120), sourceUrl: z.url().nullable(), observedAt: z.iso.date(), estimate: z.literal(true),
})

export type CanonicalIngredient = z.infer<typeof canonicalIngredientSchema>
export type RecipeRequirement = z.infer<typeof recipeRequirementSchema>
export type RecipeV2 = z.infer<typeof recipeV2Schema>
export type PackageOffer = z.infer<typeof packageOfferSchema>
