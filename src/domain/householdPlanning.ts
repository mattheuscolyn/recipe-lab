import { appStorage } from '../cloud/storage'
import { loadWeeklyOperations, emptyWeeklyOperations } from './weeklyOperations'
import { z } from 'zod'

const vote = z.enum(['like', 'dislike', 'unknown'])
const meals = z.object({ breakfast: z.boolean(), lunch: z.boolean(), dinner: z.boolean() })
const portions = z.object({ breakfast: z.number().int().min(1).max(12), lunch: z.number().int().min(1).max(12), dinner: z.number().int().min(1).max(12) })
const days = z.array(z.number().int().min(0).max(6))
export const settingsSchema = z.object({
  includedMeals: meals.default({ breakfast: false, lunch: false, dinner: true }),
  portions: portions.default({ breakfast: 2, lunch: 2, dinner: 2 }),
  lunchDays: days.default([0, 1, 2, 3, 4]),
  dinnerDays: days.default([0, 1, 2, 3, 4, 5, 6]),
  sundayPrep: z.boolean().default(true),
  officeLunches: z.boolean().default(true),
  cookLunchAtHome: z.boolean().default(false),
  allowOfficeRice: z.boolean().default(false),
  allowOfficeAssembly: z.boolean().default(false),
  costPriority: z.enum(['low', 'balanced', 'high']).default('balanced'),
  maxDinnerActiveMinutes: z.number().int().min(1).max(180).default(45),
  lookbackDays: z.number().int().min(0).max(180).default(28),
  avoidedRecipeIds: z.array(z.string().uuid()).default([]),
  preferredRecipeIds: z.array(z.string().uuid()).default([]),
  householdVotes: z.record(z.string(), z.object({ personA: vote, personB: vote })).default({}),
})
export type HouseholdSettings = z.infer<typeof settingsSchema>
export const recordedMealSchema = z.object({
  id: z.string(),
  recipeId: z.string().uuid(),
  servedAt: z.iso.datetime(),
  feedback: z.enum(['cooked', 'eaten', 'liked', 'disliked']),
})
export const historySchema = z.array(recordedMealSchema)
export type RecordedMeal = z.infer<typeof recordedMealSchema>
const settingsKey = 'recipe-lab.household-settings.v1'
const historyKey = 'recipe-lab.eating-history.v1'
const feedbackKey = 'recipe-lab.recipe-feedback.v1'
export const feedbackSchema = z.object({ disliked: z.array(z.string().uuid()).default([]), notForLunch: z.array(z.string().uuid()).default([]) })

function read<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
  try { return schema.parse(JSON.parse(appStorage().getItem(key) ?? 'null')) } catch { return fallback }
}

export const loadHouseholdSettings = () => read(settingsKey, settingsSchema, settingsSchema.parse({}))
export const saveHouseholdSettings = (settings: HouseholdSettings) => appStorage().setItem(settingsKey, JSON.stringify(settingsSchema.parse(settings)))
function operationalMeals() {
  try { return loadWeeklyOperations(appStorage()).eaten } catch { return emptyWeeklyOperations().eaten }
}
export function loadEatingHistory(actual = operationalMeals()): RecordedMeal[] {
  const legacy = read(historyKey, historySchema, [])
  const migrated = new Map(Object.entries(actual).map(([id, meal]) => [`${id}:${meal.recipeId}`, meal]))
  return [
    ...legacy.filter(({ id }) => !migrated.has(id)),
    ...[...migrated].map(([id, meal]): RecordedMeal => ({
      id: `actual-${id}`, recipeId: meal.recipeId, servedAt: meal.servedAt,
      feedback: legacy.find((entry) => entry.id === id)?.feedback ?? 'eaten',
    })),
  ]
}

export function loadRecordedMealPreferences(actual = operationalMeals()) {
  const scores = { loved: 5, liked: 4, okay: 3, disliked: 1 } as const
  const byRecipe: Record<string, Partial<Record<'personA' | 'personB', number>>> = {}
  const notForLunch = new Set<string>()
  const makeAgain = new Set<string>()
  for (const { recipeId, feedback } of Object.values(actual).sort((a, b) => a.servedAt.localeCompare(b.servedAt))) {
    const rating = byRecipe[recipeId] ??= {}
    for (const person of ['personA', 'personB'] as const) {
      const selection = feedback[person]
      if (selection) rating[person] = scores[selection]
    }
    if (feedback.notForLunch) notForLunch.add(recipeId)
    if (feedback.makeAgain) makeAgain.add(recipeId)
  }
  return { byRecipe, notForLunch: [...notForLunch], makeAgain: [...makeAgain] }
}

export function combineMealVotes(settings: HouseholdSettings['householdVotes'], recorded: ReturnType<typeof loadRecordedMealPreferences>) {
  const next = { ...settings }
  for (const [recipeId, ratings] of Object.entries(recorded.byRecipe)) {
    next[recipeId] = { ...(settings[recipeId] ?? { personA: 'unknown', personB: 'unknown' }) }
    for (const person of ['personA', 'personB'] as const) {
      const value = ratings[person]
      if (value !== undefined) next[recipeId][person] = value <= 2 ? 'dislike' : value >= 4 ? 'like' : 'unknown'
    }
  }
  return next
}
export const loadRecipeFeedback = () => read(feedbackKey, feedbackSchema, feedbackSchema.parse({}))

export function saveEatingHistory(entry: RecordedMeal | { id: string }) {
  const previous = read(historyKey, historySchema, []).filter(({ id }) => id !== entry.id)
  const next = 'recipeId' in entry ? [...previous, recordedMealSchema.parse(entry)] : previous
  appStorage().setItem(historyKey, JSON.stringify(next))
}

export function toggleRecipeFeedback(recipeId: string, kind: 'disliked' | 'notForLunch') {
  const previous = loadRecipeFeedback()
  const entries = previous[kind]
  const next = { ...previous, [kind]: entries.includes(recipeId) ? entries.filter((id) => id !== recipeId) : [...entries, recipeId] }
  appStorage().setItem(feedbackKey, JSON.stringify(feedbackSchema.parse(next)))
}

export function eatingPreferences(history: RecordedMeal[], ratings: Record<string, number | null>, disliked: string[]) {
  const result = { ...ratings }
  for (const item of [...history].sort((a, b) => a.servedAt.localeCompare(b.servedAt))) {
    if (item.feedback === 'liked' || item.feedback === 'disliked') result[item.recipeId] = item.feedback === 'liked' ? 5 : 1
  }
  for (const id of disliked) result[id] = 1
  return result
}
