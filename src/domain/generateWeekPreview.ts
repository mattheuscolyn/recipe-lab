import { planningRequestSchema, type PlanningRequest } from './generatorV3'
import type { PantryAvailability } from './planningGroceryV3'
import type { RecipeV3 } from './recipeV3'
import { z } from 'zod'
import type { LocalPrice } from './basketPricing'

export type GenerateWeekMode = 'demo' | 'real'
export type MealKind = 'breakfast' | 'lunch' | 'dinner'
export type HouseholdVote = 'like' | 'dislike' | 'unknown'
export type MealOverride = { skipped?: boolean; portions?: number; lockedRecipeId?: string | null; avoidRecipeIds?: string[] }

export const initialPrepWindowSchema = z.object({
  date: z.iso.date(), start: z.iso.time({ precision: -1 }), end: z.iso.time({ precision: -1 }),
}).refine(({ start, end }) => start < end, { message: 'Prep needs an end time after its start.' })
export type InitialPrepWindow = z.infer<typeof initialPrepWindowSchema>

export type GenerateWeekPreviewConfiguration = {
  weekStart: string
  timeZone: string
  mode: GenerateWeekMode
  includedMeals: Record<MealKind, boolean>
  portions: Record<MealKind, number>
  sundayPrep: boolean
  initialPrepWindow?: InitialPrepWindow
  maxDinnerActiveMinutes: number
  officeLunches: boolean
  cookLunchAtHome?: boolean
  avoidedRecipeIds: string[]
  preferredRecipeIds: string[]
  householdVotes?: Record<string, { personA: HouseholdVote; personB: HouseholdVote }>
  ratings?: Record<string, number | null>
  recentMeals?: PlanningRequest['recentMeals']
  recentLookbackDays?: number
  historyAsOf?: string
  earliestCookingStart?: string
  prices?: LocalPrice[]
  lunchDays?: number[]
  dinnerDays?: number[]
  notForLunch?: string[]
  overrides?: Record<string, MealOverride>
  pantry?: PantryAvailability[]
  personalRecipes?: RecipeV3[]
  personalAssessments?: PlanningRequest['serviceAssessments']
  allowOfficeRice?: boolean
  allowOfficeAssembly?: boolean
  costPriority?: PlanningRequest['costPriority']
}

const pad = (value: number) => String(value).padStart(2, '0')

export function shiftIsoDate(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`
}

/** Converts a wall-clock date/time to an instant without assuming the browser or server zone. */
export function localDateTimeToIso(date: string, time: string, timeZone: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  const target = Date.UTC(year, month - 1, day, hour, minute)
  let instant = target
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(instant))
    const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((item) => item.type === type)?.value)
    const represented = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'))
    instant += target - represented
  }
  return new Date(instant).toISOString()
}

const mealTime: Record<MealKind, string> = { breakfast: '08:00', lunch: '12:00', dinner: '19:00' }
const keyFor = (date: string, meal: MealKind) => `${date}-${meal}`

export function suggestedMealSide(recipe: RecipeV3): string | null {
  const main = new Set(recipe.requirements.filter(({ optional }) => !optional).map(({ canonicalIngredientId }) => canonicalIngredientId))
  if (main.has('ingredient-tofu') && ![...main].some((id) => /(?:rice|noodle|orzo|potato|bread)$/.test(id))) return 'a whole-grain roll or steamed vegetables'
  if (main.has('ingredient-black-beans') && /\bsoup\b/i.test(recipe.identity.title)) return 'whole-grain toast or a green salad'
  return null
}

export function previewCatalog(mode: GenerateWeekMode, personalRecipes: RecipeV3[] = []) {
  const recipes = personalRecipes.filter(({ review }) => review.readiness.recommendationReady)
  return { recipes, label: mode === 'demo' ? 'Fixture planning collection' : 'Your planning collection', personalEligibleCount: recipes.length }
}

export function buildGenerateWeekPreviewRequest(configuration: GenerateWeekPreviewConfiguration): PlanningRequest {
  const catalog = previewCatalog(configuration.mode, configuration.personalRecipes)
  const dates = Array.from({ length: 7 }, (_, index) => shiftIsoDate(configuration.weekStart, index))
  const meals: MealKind[] = ['breakfast', 'lunch', 'dinner']
  const cookLunchAtHome = configuration.cookLunchAtHome === true && !configuration.officeLunches
  const recipeById = new Map(catalog.recipes.map((recipe) => [recipe.identity.recipeId, recipe]))
  const mealRequirements = dates.flatMap((date, dayIndex) => meals.map((meal) => {
    const override = configuration.overrides?.[keyFor(date, meal)] ?? {}
    const portions = override.portions ?? configuration.portions[meal]
    const days = meal === 'lunch' ? configuration.lunchDays : meal === 'dinner' ? configuration.dinnerDays : undefined
    const skipped = override.skipped ?? (!configuration.includedMeals[meal] || (days !== undefined && !days.includes(dayIndex)))
    const locked = Boolean(override.lockedRecipeId && recipeById.has(override.lockedRecipeId))
    return {
      mealRequirementId: `meal-requirement-${date}-${meal}`,
      date,
      intendedAt: localDateTimeToIso(date, mealTime[meal], configuration.timeZone),
      timeZone: configuration.timeZone,
      meal,
      requestedPortions: skipped ? 0 : portions,
      status: skipped ? 'skipped' as const : 'unplanned' as const,
      constraints: {
        maxActiveMinutes: meal === 'breakfast' ? 25 : meal === 'lunch' ? (cookLunchAtHome ? 30 : 10) : configuration.maxDinnerActiveMinutes,
        maxElapsedMinutes: meal === 'breakfast' ? 90 : meal === 'lunch' ? (cookLunchAtHome ? 60 : 15) : 120,
        mustUseIngredientIds: [],
        avoidRecipeIds: [...new Set([...(override.avoidRecipeIds ?? []), ...(meal === 'lunch' ? configuration.notForLunch ?? [] : [])])],
        allowLunchCooking: cookLunchAtHome,
      },
      lock: { locked, reason: locked ? 'Locked in the interactive draft preview.' : null },
    }
  }))
  const initialPrep = configuration.initialPrepWindow && initialPrepWindowSchema.parse(configuration.initialPrepWindow)
  const cookingWindows = [
    ...(initialPrep ? [{
      cookingWindowId: 'cooking-window-initial-prep',
      start: localDateTimeToIso(initialPrep.date, initialPrep.start, configuration.timeZone),
      end: localDateTimeToIso(initialPrep.date, initialPrep.end, configuration.timeZone), maxActiveMinutes: 90,
    }] : []),
    ...(configuration.sundayPrep && !initialPrep ? [{ cookingWindowId: 'cooking-window-sunday-prep', start: localDateTimeToIso(shiftIsoDate(configuration.weekStart, -1), '09:00', configuration.timeZone), end: localDateTimeToIso(shiftIsoDate(configuration.weekStart, -1), '15:00', configuration.timeZone), maxActiveMinutes: 90 }] : []),
    ...dates.flatMap((date) => [
      ...(configuration.mode === 'demo' || mealRequirements.some((meal) => meal.date === date && meal.meal === 'breakfast' && meal.status !== 'skipped')
        ? [{ cookingWindowId: `cooking-window-${date}-breakfast`, start: localDateTimeToIso(date, '06:30', configuration.timeZone), end: localDateTimeToIso(date, '08:00', configuration.timeZone), maxActiveMinutes: 25 }] : []),
      ...(cookLunchAtHome ? [{ cookingWindowId: `cooking-window-${date}-lunch`, start: localDateTimeToIso(date, '11:00', configuration.timeZone), end: localDateTimeToIso(date, '12:00', configuration.timeZone), maxActiveMinutes: 30 }] : []),
      ...(configuration.mode === 'demo' || !configuration.officeLunches ? [{ cookingWindowId: `cooking-window-${date}-prep`, start: localDateTimeToIso(date, '14:00', configuration.timeZone), end: localDateTimeToIso(date, '17:00', configuration.timeZone), maxActiveMinutes: 60 }] : []),
      ...(!initialPrep || mealRequirements.some((meal) => meal.date === date && meal.meal === 'dinner' && meal.status !== 'skipped')
        ? [{ cookingWindowId: `cooking-window-${date}-dinner`, start: localDateTimeToIso(date, '17:00', configuration.timeZone), end: localDateTimeToIso(date, '19:00', configuration.timeZone), maxActiveMinutes: configuration.maxDinnerActiveMinutes }] : []),
    ]),
  ]
  const lockedChoices = mealRequirements.flatMap((requirement) => {
    const lockedRecipeId = configuration.overrides?.[keyFor(requirement.date, requirement.meal)]?.lockedRecipeId
    const recipe = lockedRecipeId ? recipeById.get(lockedRecipeId) : null
    return recipe ? [{ mealRequirementId: requirement.mealRequirementId, recipeId: recipe.identity.recipeId, recipeRevisionId: recipe.identity.revisionId }] : []
  })
  const earliestCookingStart = configuration.earliestCookingStart
  const availableCookingWindows = earliestCookingStart
    ? cookingWindows.filter(({ end }) => end > earliestCookingStart)
        .map((window) => ({ ...window, start: window.start < earliestCookingStart ? earliestCookingStart : window.start }))
    : cookingWindows
  return planningRequestSchema.parse({
    requestId: `planning-request-${configuration.mode}-${configuration.weekStart}`,
    horizon: { start: dates[0], end: dates[6] },
    mealRequirements,
    recipeSnapshot: catalog.recipes,
    pantry: configuration.pantry ?? [],
    preparedLots: [],
    recentMeals: configuration.recentMeals ?? [],
    recentLookbackDays: configuration.recentLookbackDays,
    historyAsOf: configuration.historyAsOf,
    prices: configuration.prices,
    cookingWindows: availableCookingWindows,
    serviceAssessments: configuration.personalAssessments ?? [],
    practicalPrep: configuration.mode === 'real' ? true : undefined,
    costPriority: configuration.costPriority,
    hardConstraints: { avoidedRecipeIds: configuration.avoidedRecipeIds, avoidedIngredientIds: [] },
    preferences: {
      preferredRecipeIds: configuration.preferredRecipeIds,
      householdRecipePreferences: [...new Set([...Object.keys(configuration.householdVotes ?? {}), ...Object.keys(configuration.ratings ?? {})])].map((recipeId) => {
        const votes = configuration.householdVotes?.[recipeId] ?? { personA: 'unknown', personB: 'unknown' }
        return {
        recipeId,
        likedVotes: [votes.personA, votes.personB].filter((vote) => vote === 'like').length,
        dislikedVotes: [votes.personA, votes.personB].filter((vote) => vote === 'dislike').length,
        unknownVotes: [votes.personA, votes.personB].filter((vote) => vote === 'unknown').length,
        rating: configuration.ratings?.[recipeId],
      }}).filter(({ recipeId }) => recipeById.has(recipeId)),
    },
    lockedChoices,
    officeLunchPolicy: { enabled: configuration.officeLunches, maxAssembly: configuration.allowOfficeAssembly ? 'simple' : 'none', requireReheatingSuitable: true, allowIntrusiveOdors: false, allowRiceBased: configuration.allowOfficeRice ?? false },
  })
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonicalize(item)]))
  return value
}

export function generateWeekConfigurationFingerprint(configuration: GenerateWeekPreviewConfiguration): string {
  const stable = {
    ...configuration,
    personalRecipes: (configuration.personalRecipes ?? []).map(({ identity }) => ({ recipeId: identity.recipeId, revisionId: identity.revisionId })).sort((left, right) => left.recipeId.localeCompare(right.recipeId)),
  }
  const text = JSON.stringify(canonicalize(stable))
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 0x01000193) }
  return `config-${(hash >>> 0).toString(16).padStart(8, '0')}`
}
