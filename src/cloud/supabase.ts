import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { CloudConflict, type CloudBackend } from './storage'

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
const validUrl = url && URL.canParse(url) && new URL(url).protocol === 'https:'
const localDevelopment = import.meta.env.DEV && url && URL.canParse(url) && ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
export const cloudConfigurationError = Boolean(url || key) && (!(validUrl || localDevelopment) || !key?.startsWith('sb_publishable_'))
export const supabase = !cloudConfigurationError && url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', detectSessionInUrl: true },
}) : null

const householdSchema = z.object({ id: z.uuid(), owner_id: z.uuid(), name: z.string(), is_personal: z.boolean() })
export type Household = z.infer<typeof householdSchema>

export async function listHouseholds(client: SupabaseClient): Promise<Household[]> {
  const { data, error } = await client.rpc('recipe_lab_households')
  if (error) throw error
  return householdSchema.array().parse(data)
}

export function backendFor(client: SupabaseClient, actor: string, household: string): CloudBackend {
  return {
    read: async () => {
      const { data, error } = await client.rpc('recipe_lab_read', { actor, household })
      if (error) throw error
      return z.record(z.string(), z.string()).parse(data)
    },
    commit: async (changes, initialImport = false) => {
      const { error } = await client.rpc('recipe_lab_commit', { actor, household, changes, initial_import: initialImport })
      if (error?.code === '40001') throw new CloudConflict(error.message)
      if (error) throw error
    },
  }
}

export function signInRedirect() {
  return new URL(import.meta.env.BASE_URL, window.location.origin).href
}
