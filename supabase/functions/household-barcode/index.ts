import { lookup } from './handler.ts'

Deno.serve(request => lookup(request, {
  enabled: Deno.env.get('OFF_LOOKUP_ENABLED') === 'true',
  contact: Deno.env.get('OFF_APP_CONTACT') ?? '',
  url: Deno.env.get('SUPABASE_URL') ?? '',
  key: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
}))
