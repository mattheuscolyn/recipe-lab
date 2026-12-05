import { WORKSPACE_SCOPE_KEY } from '../domain/workspaceKeys'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { CloudConflict, type CloudBackend } from './storage'

const configSchema = z.object({
  url: z.url().refine((value) => {
    const url = new URL(value)
    return url.protocol === 'https:' || (import.meta.env.DEV && ['localhost', '127.0.0.1'].includes(url.hostname))
  }),
  publishableKey: z.string().startsWith('sb_publishable_'),
})

let client: SupabaseClient | null = null
export async function loadSupabaseClient() {
  if (client) return client
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey } = import.meta.env
  const rawConfig = url || publishableKey ? { url, publishableKey } : await fetch(new URL(`${import.meta.env.BASE_URL}account-config.json`, window.location.origin), { cache: 'no-cache' }).then((response) => {
    if (!response.ok) throw new Error('Account configuration could not be loaded.')
    return response.json()
  })
  const config = configSchema.parse(rawConfig)
  return client ??= createClient(config.url, config.publishableKey, { auth: { flowType: 'pkce', detectSessionInUrl: true } })
}

export function getAccountClient() {
  if (!client) throw new Error('The account service is unavailable.')
  return client
}

export async function hasRecipeLabAccess(client: SupabaseClient) {
  const { data, error } = await client.rpc('recipe_lab_access')
  if (error) throw error
  return data === true
}

const householdSchema = z.object({ id: z.uuid(), owner_id: z.uuid(), name: z.string(), is_personal: z.boolean() })
export type Household = z.infer<typeof householdSchema>

export async function listHouseholds(client: SupabaseClient): Promise<Household[]> {
  const { data, error } = await client.rpc('recipe_lab_households')
  if (error) throw error
  return householdSchema.array().parse(data)
}

export function backendFor(client: SupabaseClient, actor: string, household: string, onAccessChanged?: () => void): CloudBackend {
  let loadedScope: string | null | undefined
  return {
    read: async () => {
      const { data, error } = await client.rpc('recipe_lab_workspace_read', { actor, household })
      if (error?.code === '42501') onAccessChanged?.()
      if (error) throw error
      const records = z.record(z.string(), z.string()).parse(data)
      const scope = records[WORKSPACE_SCOPE_KEY] ?? null
      if (loadedScope !== undefined && scope !== loadedScope) {
        onAccessChanged?.()
        throw new Error('Workspace access changed. Reopen Recipe Lab.')
      }
      loadedScope = scope
      return records
    },
    commit: async (changes, _initialImport, expectedRevision) => {
      if (loadedScope === undefined) throw new Error('Load the workspace before saving.')
      const { data, error } = await client.rpc('recipe_lab_workspace_commit', { actor, household, expected_scope: loadedScope, changes, expected_revision: expectedRevision ?? null })
      if (error?.code === '42501') onAccessChanged?.()
      if (error?.code === '40001') throw new CloudConflict(error.message)
      if (error) throw error
      if (data) return z.string().parse(data)
    },
  }
}

export function signInRedirect() {
  return new URL(import.meta.env.BASE_URL, window.location.origin).href
}
