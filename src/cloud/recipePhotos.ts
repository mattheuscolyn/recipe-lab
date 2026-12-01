import { z } from 'zod'
import { activeCloudAccount, appStorage, recipePhotosKey } from './storage'
import { getAccountClient } from './supabase'

const bucket = 'recipe-photos'
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const
const pathPattern = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp)$/
const photoSchema = z.object({
  path: z.string().regex(pathPattern),
  attribution: z.string().trim().max(300),
})
export type RecipePhoto = z.infer<typeof photoSchema>
export const recipePhotosSchema = z.record(z.uuid(), photoSchema)
const downloads = new WeakMap<Storage, Map<string, Promise<Blob>>>()

export function readRecipePhoto(recipeId: string, storage = appStorage()) {
  try { return recipePhotosSchema.parse(JSON.parse(storage.getItem(recipePhotosKey) ?? '{}'))[recipeId] ?? null }
  catch { return null }
}

export function saveRecipePhoto(recipeId: string, photo: RecipePhoto, storage = appStorage()) {
  const records = recipePhotosSchema.parse(JSON.parse(storage.getItem(recipePhotosKey) ?? '{}'))
  storage.setItem(recipePhotosKey, JSON.stringify(recipePhotosSchema.parse({ ...records, [recipeId]: photo })))
}

export async function uploadRecipePhoto(recipeId: string, file: File, attribution: string) {
  const account = activeCloudAccount()
  if (!account) throw new Error('Sign in before uploading a recipe photo.')
  const extension = Object.hasOwn(extensions, file.type) ? extensions[file.type as keyof typeof extensions] : null
  if (!extension || !file.size || file.size > 5 * 1024 * 1024) throw new Error('Choose a JPEG, PNG, or WebP photo up to 5 MB.')
  const photo = photoSchema.parse({ path: `${account.household}/${recipeId}/${crypto.randomUUID()}.${extension}`, attribution })
  const { error } = await getAccountClient().storage.from(bucket).upload(photo.path, await file.arrayBuffer(), { contentType: file.type, upsert: false })
  if (error) throw new Error(error.message)
  return photo
}

export function downloadRecipePhoto(path: string) {
  const account = activeCloudAccount()
  if (!account || !pathPattern.test(path) || !path.startsWith(`${account.household}/`)) return Promise.reject(new Error('This image is unavailable.'))
  const storage = appStorage()
  const cache = downloads.get(storage) ?? new Map<string, Promise<Blob>>()
  downloads.set(storage, cache)
  const existing = cache.get(path)
  if (existing) return existing
  const pending = getAccountClient().storage.from(bucket).download(path).then(({ data, error }) => {
    if (error || !data) throw new Error('This image is unavailable.')
    return data
  }).catch((error: unknown) => { cache.delete(path); throw error })
  cache.set(path, pending)
  return pending
}
