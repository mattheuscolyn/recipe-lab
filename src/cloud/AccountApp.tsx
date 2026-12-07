import { WORKSPACE_SCOPE_KEY } from '../domain/workspaceKeys'
import { CookingGuideReader } from './cookingGuide'
import { useCallback, lazy, Suspense, useEffect, useState } from 'react'
import './account.css'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { ActionMenu } from '../components/ActionMenu'
import { HouseholdTransfer } from '../components/HouseholdTransfer'
import { exportHousehold } from '../domain/householdTransfer'
import { activateAccountStorage, CloudStorage, type CloudStatus } from './storage'
import { backendFor, hasRecipeLabAccess, listHouseholds, loadSupabaseClient, signInRedirect, type Household } from './supabase'

const App = lazy(() => import('../App'))

function description(error: unknown) {
  return error && typeof error === 'object' && 'message' in error ? String(error.message) : 'The account request could not be completed.'
}

function download(raw: string, name: string) {
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function SignIn({ client }: { client: SupabaseClient }) {
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState(() => new URLSearchParams(window.location.search).get('error_description') ?? '')
  const [busy, setBusy] = useState(false)
  const [linkRequested, setLinkRequested] = useState(false)
  const signIn = async () => {
    setBusy(true)
    setLinkRequested(false)
    try {
      const { error } = await client.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: signInRedirect() } })
      if (error) throw error
      setLinkRequested(true)
      setMessage('Check your email for the sign-in link.')
    } catch { setMessage('We could not send a sign-in link. Check that this is your approved email and try again.') }
    finally { setBusy(false) }
  }
  return <main className="account-entry">
    <h1>Sign in to Recipe Lab</h1>
    <p>Keep your recipes, pantry, and saved weeks available on your phone and computer.</p>
    <form className="account-form" onSubmit={(event) => { event.preventDefault(); void signIn() }}>
      <label>Email address <input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)}/></label>
      <button type="submit" className="account-submit" disabled={busy}>Email me a sign-in link</button>
    </form>
    <div role="status" className="account-feedback">
      {message ? <p>{message}</p> : null}
      {linkRequested ? <p>Open the link in the browser where you requested it. Check Spam if the email hasn’t arrived.</p> : null}
    </div>
  </main>
}

type Workspace = { storage: CloudStorage; household: Household }

function SignedIn({ client, actor, email }: { client: SupabaseClient; actor: string; email: string }) {
  const readGuide = useCallback(async (recipeId: string, revisionId: string) => {
    const { data, error } = await client.rpc('recipe_lab_cooking_guide', { p_recipe: recipeId, p_revision: revisionId })
    return error ? null : data
  }, [client])
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [appVersion, setAppVersion] = useState(0)
  const [status, setStatus] = useState<CloudStatus>('saved')
  const [message, setMessage] = useState('')
  const [loadingError, setLoadingError] = useState('')
  const [denied, setDenied] = useState(false)
  const [backupDownloaded, setBackupDownloaded] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    let storage: CloudStorage | null = null
    const open = async () => {
      try {
        if (!await hasRecipeLabAccess(client)) {
          if (!cancelled) setDenied(true)
          return
        }
        const household = (await listHouseholds(client)).find(({ owner_id, is_personal }) => owner_id === actor && is_personal)
        if (!household) throw new Error('Your private kitchen could not be opened.')
        const backend = backendFor(client, actor, household.id, () => {
          if (cancelled) return
          storage?.close()
          activateAccountStorage(null)
          setWorkspace(null)
          setLoadingError('Workspace access changed. Reopen your kitchen to continue.')
        })
        const records = await backend.read()
        if (cancelled) return
        storage = new CloudStorage(records, backend, setStatus, { user: actor, household: household.id })
        activateAccountStorage(storage)
        setWorkspace({ storage, household })
      } catch (error) {
        if (!cancelled) {
          if (error && typeof error === 'object' && 'code' in error && error.code === '42501') setDenied(true)
          else setLoadingError(description(error))
        }
      }
    }
    void open()
    return () => {
      cancelled = true
      if (storage) { storage.close(); activateAccountStorage(null) }
    }
  }, [actor, attempt, client])

  useEffect(() => {
    if (!workspace) return
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (workspace.storage.hasPending()) event.preventDefault()
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [workspace])

  const perform = async (action: () => Promise<void>) => {
    setBusy(true)
    setMessage('')
    try { await action() }
    catch (error) { setMessage(description(error)) }
    finally { setBusy(false) }
  }
  const signOut = async () => {
    const { error } = await client.auth.signOut({ scope: 'local' })
    if (error) throw error
  }

  if (!workspace) return <main className="account-entry">
    <h1>{denied ? 'Access denied' : 'Your Recipe Lab account'}</h1>
    {denied ? <p>This kitchen is available to approved accounts. Sign out to try a different account.</p> :
      loadingError ? <><p role="alert">{loadingError}</p><button type="button" onClick={() => { setLoadingError(''); setAttempt(attempt + 1) }}>Retry loading</button></> :
        <p role="status">Checking private kitchen access…</p>}
    {denied || loadingError ? <button type="button" disabled={busy} onClick={() => void perform(signOut)}>Sign out</button> : null}
    {message ? <p role="status">{message}</p> : null}
  </main>

  const { storage, household } = workspace
  const needsAttention = status === 'error' || status === 'conflict'
  const statusText = {
    saved: 'Synced',
    saving: 'Saving…',
    error: 'Your changes are still in this tab. Retry saving or download a recovery backup.',
    conflict: 'Another device changed this data. Back up your pending changes before loading the cloud version.',
  }[status]
  const account = <div className="header-account">
    <span className={`sync-status ${needsAttention ? 'needs-attention' : ''}`} role="status">
      {needsAttention ? 'Sync issue' : statusText}
    </span>
    <ActionMenu label="Account" className="account-menu">
      <div className="account-identity"><strong>{storage.getItem(WORKSPACE_SCOPE_KEY) ? 'Household kitchen' : household.name}</strong><small>{email}</small></div>
      <HouseholdTransfer/>
      <button type="button" disabled={busy} onClick={() => void perform(async () => {
        await storage.reload()
        setAppVersion((value) => value + 1)
      })}>Refresh account data</button>
      <button type="button" disabled={busy} onClick={() => void perform(async () => {
        await storage.flush()
        await signOut()
      })}>Sign out</button>
      {busy ? <small role="status">Working…</small> : null}
    </ActionMenu>
  </div>
  const accountNotice = needsAttention || message ? (
    <section className="account-notice" aria-label="Account sync">
      {needsAttention ? <p role="alert"><strong>{status === 'conflict' ? 'Sync conflict' : 'Changes couldn’t sync'}</strong> {statusText}</p> : null}
      {status === 'error' || status === 'conflict' ? <div className="section-jumps">
        {status === 'error' ? <button type="button" disabled={busy} onClick={() => void perform(() => storage.flush())}>Retry save</button> : null}
        <button type="button" onClick={() => { download(exportHousehold(storage, new Date().toISOString()), 'recipe-lab-pending-changes.json'); setBackupDownloaded(true) }}>Download recovery backup</button>
        <button type="button" disabled={busy || !backupDownloaded} onClick={() => void perform(async () => {
          await storage.reload(true)
          setAppVersion((value) => value + 1)
          setBackupDownloaded(false)
        })}>Use cloud version</button>
      </div> : null}
      {message ? <p role="alert">{message}</p> : null}
    </section>
  ) : null
  return <Suspense fallback={<p role="status">Opening My Recipes…</p>}>
    <CookingGuideReader.Provider value={readGuide}><App key={appVersion} account={account} accountNotice={accountNotice}/></CookingGuideReader.Provider>
  </Suspense>
}

function ConnectedApp({ client }: { client: SupabaseClient }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [error, setError] = useState('')
  useEffect(() => {
    const { data: { subscription } } = client.auth.onAuthStateChange((event, next) => {
      if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED') setSession(next)
    })
    void client.auth.getSession().then(({ error }) => { if (error) setError(error.message) })
    return () => subscription.unsubscribe()
  }, [client])
  if (session === undefined) return <main className="account-entry"><p role="status">{error || 'Checking your session…'}</p></main>
  return session ? <SignedIn key={session.user.id} client={client} actor={session.user.id} email={session.user.email ?? 'Signed in'}/> : <SignIn client={client}/>
}

export function AccountApp() {
  const [client, setClient] = useState<SupabaseClient | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    void loadSupabaseClient().then((value) => { if (active) setClient(value) }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [])
  return client ? <ConnectedApp client={client}/> : <main className="account-entry">
    <h1>Recipe Lab</h1>
    <p role="status">{error ? 'Sign-in is temporarily unavailable. Reload to try again.' : 'Loading sign-in…'}</p>
  </main>
}
