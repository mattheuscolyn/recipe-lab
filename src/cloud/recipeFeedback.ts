import { z } from 'zod'
import { getAccountClient } from './supabase'

const stars = z.number().int().min(1).max(5)
const feedbackSchema = z.object({
  shared: z.boolean(),
  actor: z.uuid(),
  people: z.array(z.object({
    id: z.uuid(), name: z.string(), stars: stars.nullable(), version: z.uuid().nullable(),
  })).min(1),
  notes: z.array(z.object({
    id: z.uuid(), authorId: z.uuid(), author: z.string(), body: z.string(),
    createdAt: z.string().nullable(), updatedAt: z.string().nullable(), version: z.uuid().nullable(),
  })),
})

export type RecipeFeedback = z.infer<typeof feedbackSchema>
export type FeedbackChange =
  | { action: 'rating'; stars: number | null; expected: string | null }
  | { action: 'add'; body: string }
  | { action: 'edit'; body: string; note_id: string; expected: string }
  | { action: 'delete'; note_id: string; expected: string }

export async function readRecipeFeedback(recipeId: string) {
  const { data, error } = await getAccountClient().rpc('recipe_lab_feedback', { target: recipeId })
  if (error) throw error
  return feedbackSchema.nullable().parse(data)
}

export async function writeRecipeFeedback(recipeId: string, change: FeedbackChange) {
  const { error } = await getAccountClient().rpc('recipe_lab_save_feedback', { target: recipeId, ...change })
  if (error) {
    if (error.code === '40001') throw new Error('Feedback changed on another device. Refresh before trying again.')
    throw error
  }
}

export async function readFeedbackRatings() {
  const { data, error } = await getAccountClient().rpc('recipe_lab_feedback_ratings')
  if (error) throw new Error('Recipe ratings could not be loaded. Try generating your plan again.')
  return z.record(z.uuid(), stars).nullable().parse(data)
}
