import { z } from 'zod'
import { appStorage, curationKey, personalNotesKey, sharedRatingsKey } from '../cloud/storage'
import { activePersonalRecipes, type PersonalRecipeLibrary } from './personalRecipesV3'

const rating = z.number().int().min(1).max(5)
export const recipeNoteSchema = z.object({
  rating: rating.nullable(),
  reaction: z.string().max(1500),
  substitutions: z.string().max(1500),
  preparation: z.string().max(1500),
  makeAgain: z.boolean(),
  officeLunch: z.enum(['unknown', 'yes', 'no']),
  prepAhead: z.enum(['unknown', 'yes', 'no']),
  handling: z.string().max(1500),
  lastCooked: z.iso.date().nullable(),
  sharedRatings: z.record(z.uuid(), rating),
})
export const recipeNotesSchema = z.record(z.uuid(), recipeNoteSchema)
export const curationSchema = z.array(z.uuid())
const sharedSchema = z.array(z.object({ recipeId: z.uuid(), userId: z.uuid(), rating }))
export type RecipeNote = z.infer<typeof recipeNoteSchema>
export const emptyRecipeNote: RecipeNote = {
  rating: null, reaction: '', substitutions: '', preparation: '', makeAgain: false,
  officeLunch: 'unknown', prepAhead: 'unknown', handling: '', lastCooked: null, sharedRatings: {},
}

export function loadRecipeNotes(storage = appStorage()) {
  return recipeNotesSchema.parse(JSON.parse(storage.getItem(personalNotesKey) ?? '{}'))
}

export function saveRecipeNote(recipeId: string, note: RecipeNote, storage = appStorage()) {
  const notes = recipeNotesSchema.parse({ ...loadRecipeNotes(storage), [recipeId]: note })
  storage.setItem(personalNotesKey, JSON.stringify(notes))
}

export function loadSharedRatings(storage = appStorage()) {
  return sharedSchema.parse(JSON.parse(storage.getItem(sharedRatingsKey) ?? '[]'))
}

export function setRecipeInCollection(recipeId: string, enabled: boolean, storage = appStorage()) {
  const excluded = new Set(curationSchema.parse(JSON.parse(storage.getItem(curationKey) ?? '[]')))
  if (enabled) excluded.delete(recipeId)
  else excluded.add(recipeId)
  if (excluded.size || storage.getItem(curationKey)) storage.setItem(curationKey, JSON.stringify([...excluded].sort()))
}

export function isInPlanningCollection(recipeId: string, storage = appStorage()) {
  try { return !curationSchema.parse(JSON.parse(storage.getItem(curationKey) ?? '[]')).includes(recipeId) }
  catch { return false }
}

export function curatedRecipes(library: PersonalRecipeLibrary, storage = appStorage()) {
  return activePersonalRecipes(library).filter(({ identity }) => isInPlanningCollection(identity.recipeId, storage))
}

export function notePlanningSignals(storage = appStorage(), accountId?: string) {
  let notes: ReturnType<typeof loadRecipeNotes>
  let shared: ReturnType<typeof loadSharedRatings>
  try { notes = loadRecipeNotes(storage); shared = loadSharedRatings(storage) }
  catch { return { ratings: {}, makeAgain: [], notForLunch: [], notForPrep: [], recentMeals: [] } }
  const byRecipe = new Map<string, number[]>()
  for (const { recipeId, rating, userId } of shared) {
    if (userId !== accountId) byRecipe.set(recipeId, [...(byRecipe.get(recipeId) ?? []), rating])
  }
  for (const [id, note] of Object.entries(notes)) {
    if (note.rating !== null) byRecipe.set(id, [...(byRecipe.get(id) ?? []), note.rating])
  }
  return {
    ratings: Object.fromEntries([...byRecipe].map(([id, scores]) => [id, Math.round(scores.reduce((total, score) => total + score, 0) / scores.length)])),
    makeAgain: Object.entries(notes).filter(([, note]) => note.makeAgain).map(([id]) => id),
    notForLunch: Object.entries(notes).filter(([, note]) => note.officeLunch === 'no').map(([id]) => id),
    notForPrep: Object.entries(notes).filter(([, note]) => note.prepAhead === 'no').map(([id]) => id),
    recentMeals: Object.entries(notes).flatMap(([recipeId, note]) => note.lastCooked ? [{ recipeId, servedAt: `${note.lastCooked}T12:00:00.000Z` }] : []),
  }
}
