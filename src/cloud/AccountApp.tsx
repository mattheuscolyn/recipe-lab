import { useEffect, useState } from 'react'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import App from '../App'
import { exportHousehold, reviewHouseholdImport } from '../domain/householdTransfer'
import { activateAccountStorage, browserStorage, CloudStorage, migrationReceiptKey, sharedRatingsKey, type CloudStatus } from './storage'
import { backendFor, cloudConfigurationError, listHouseholds, signInRedirect, supabase, type Household } from './supabase'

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
  const signIn = async (google: boolean) => {
    setBusy(true)
    try {
      const { error } = google
        ? await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: signInRedirect() } })
        : await client.auth.signInWithOtp({ email, options: { emailRedirectTo: signInRedirect() } })
      if (error) throw error
      if (!google) setMessage('Check your email for the sign-in link.')
    } catch (error) { setMessage(description(error)) }
    finally { setBusy(false) }
  }
  return <main className="content-page account-entry">
    <h1>Sign in to Recipe Lab</h1>
    <p>Keep your recipes, pantry, and saved weeks available on your phone and computer.</p>
    <button type="button" className="primary" disabled={busy} onClick={() => void signIn(true)}>Continue with Google</button>
    <form className="cycle-fields" onSubmit={(event) => { event.preventDefault(); void signIn(false) }}>
      <label>Email address <input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)}/></label>
      <button type="submit" disabled={busy}>Email me a sign-in link</button>
    </form>
    <p role="status">{message}</p>
  </main>
}

type Workspace = { storage: CloudStorage; household: Household; households: Household[]; importBackup: string | null }
const lastHousehold = (user: string) => `recipe-lab.auth-workspace.${user}`
const browserImportedBy = 'recipe-lab.auth-browser-import-owner.v1'

function localBackup(storage: CloudStorage, actor: string): string | null {
  if (storage.getItem(migrationReceiptKey)) return null
  try {
    const browser = browserStorage()
    const owner = browser.getItem(browserImportedBy)
    if (owner && owner !== actor) return null
    const raw = exportHousehold(browser, new Date().toISOString())
    return Object.keys(JSON.parse(raw).records).length ? raw : null
  } catch { return null }
}

function SignedIn({ client, actor, email }: { client: SupabaseClient; actor: string; email: string }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [scope, setScope] = useState(() => window.sessionStorage.getItem(lastHousehold(actor)))
  const [attempt, setAttempt] = useState(0)
  const [appVersion, setAppVersion] = useState(0)
  const [status, setStatus] = useState<CloudStatus>('saved')
  const [message, setMessage] = useState('')
  const [loadingError, setLoadingError] = useState('')
  const [invitation, setInvitation] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [backupDownloaded, setBackupDownloaded] = useState(false)
  const [skipImport, setSkipImport] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    let storage: CloudStorage | null = null
    const open = async () => {
      try {
        const households = await listHouseholds(client)
        const household = households.find(({ id }) => id === scope) ?? households.find(({ owner_id }) => owner_id === actor)
        if (!household) throw new Error('The account workspace could not be opened.')
        const backend = backendFor(client, actor, household.id)
        const records = await backend.read()
        if (cancelled) return
        storage = new CloudStorage(records, backend, setStatus, { user: actor, household: household.id })
        activateAccountStorage(storage)
        setWorkspace({ storage, household, households, importBackup: localBackup(storage, actor) })
        setStatus('saved')
      } catch (error) {
        if (!cancelled) setLoadingError(description(error))
      }
    }
    void open()
    return () => {
      cancelled = true
      if (storage) {
        storage.close()
        activateAccountStorage(null)
      }
    }
  }, [actor, attempt, client, scope])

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

  if (!workspace) return <main className="content-page account-entry">
    <h1>Your Recipe Lab account</h1>
    {loadingError ? <>
      <p role="alert">{loadingError}</p>
      <button type="button" onClick={() => { setLoadingError(''); setAttempt(attempt + 1) }}>Retry loading</button>
      <button type="button" onClick={() => void client.auth.signOut({ scope: 'local' })}>Sign out</button>
    </> : <p role="status">Loading your cloud kitchen…</p>}
  </main>

  const { storage, household, households, importBackup } = workspace
  const switchHousehold = (id: string) => {
    if (storage.hasPending()) throw new Error('Save or recover pending changes before switching kitchens.')
    window.sessionStorage.setItem(lastHousehold(actor), id)
    setWorkspace(null)
    setInvitation('')
    setScope(id)
    setAttempt((value) => value + 1)
    setSkipImport(false)
    setBackupDownloaded(false)
  }
  const pendingImport = Boolean(importBackup && !skipImport)
  const targetHasData = Array.from({ length: storage.length }, (_, index) => storage.key(index)).some((key) => key !== sharedRatingsKey)
  const statusText = {
    saved: 'Account data up to date.',
    saving: 'Saving to Supabase…',
    error: 'Changes are still in this tab. Retry or download a recovery backup.',
    conflict: 'Another device changed this data. Download your pending changes before reloading cloud data.',
  }[status]

  return <>
    <section className="account-bar" aria-label="Recipe Lab account">
      <div><strong>{household.owner_id === actor ? household.name : 'Shared kitchen'}</strong><small>{email}</small></div>
      <span role="status">{statusText}</span>
      <details>
        <summary>Account and sharing</summary>
        <div className="cycle-fields">
          <label>Kitchen <select value={household.id} disabled={busy} onChange={(event) => {
            try { if (household.id !== event.target.value) switchHousehold(event.target.value) } catch (error) { setMessage(description(error)) }
          }}>
            {households.map((item) => <option key={item.id} value={item.id}>{item.owner_id === actor ? item.name : `Shared kitchen · ${item.id.slice(0, 6)}`}</option>)}
          </select></label>
          {household.owner_id === actor ? <button type="button" disabled={busy} onClick={() => void perform(async () => {
            const { data, error } = await client.rpc('recipe_lab_invite', { household: household.id })
            if (error) throw error
            setInvitation(String(data))
          })}>Create a household invitation</button> : null}
          {invitation ? <label>One-time invitation code, expires in 24 hours <input readOnly value={invitation}/></label> : null}
          <form className="cycle-fields" onSubmit={(event) => {
            event.preventDefault()
            void perform(async () => {
              if (storage.hasPending()) throw new Error('Save or recover pending changes before joining a kitchen.')
              const { data, error } = await client.rpc('recipe_lab_join', { invitation: joinCode.trim() })
              if (error) throw error
              setJoinCode('')
              switchHousehold(String(data))
            })
          }}>
            <label>Household invitation code <input value={joinCode} onChange={(event) => setJoinCode(event.target.value)} required/></label>
            <button type="submit" disabled={busy}>Join kitchen</button>
          </form>
          <button type="button" disabled={busy} onClick={() => void perform(async () => {
            await storage.reload()
            setAppVersion((value) => value + 1)
          })}>Refresh from Supabase</button>
          <button type="button" disabled={busy} onClick={() => void perform(async () => {
            await storage.flush()
            const { error } = await client.auth.signOut({ scope: 'local' })
            if (error) throw error
          })}>Sign out</button>
        </div>
      </details>
      {status === 'error' || status === 'conflict' ? <div className="section-jumps">
        {status === 'error' ? <button type="button" disabled={busy} onClick={() => void perform(() => storage.flush())}>Retry save</button> : null}
        <button type="button" onClick={() => { download(exportHousehold(storage, new Date().toISOString()), 'recipe-lab-pending-changes.json'); setBackupDownloaded(true) }}>Download recovery backup</button>
        <button type="button" disabled={busy || !backupDownloaded} onClick={() => void perform(async () => {
          await storage.reload(true)
          setAppVersion((value) => value + 1)
          setBackupDownloaded(false)
        })}>Use cloud version</button>
      </div> : null}
      {message ? <p role="status">{message}</p> : null}
    </section>
    {pendingImport ? <main className="content-page account-entry">
      <h1>Bring your browser data to your account</h1>
      <p>This browser has an older Recipe Lab library or plan. Import it only if it belongs to you and this is the kitchen where it should live.</p>
      {targetHasData ? <p role="alert">This workspace already has cloud data. Download the browser copy for recovery. The import only initializes an empty workspace.</p> : null}
      <div className="section-jumps">
        <button type="button" onClick={() => { download(importBackup!, 'recipe-lab-before-cloud.json'); setBackupDownloaded(true) }}>Download browser backup</button>
        <button type="button" className="primary" disabled={!backupDownloaded || busy || targetHasData} onClick={() => void perform(async () => {
          const review = reviewHouseholdImport(storage, importBackup!)
          await storage.importInitial({ ...review.backup.records, [migrationReceiptKey]: JSON.stringify({ importedAt: review.backup.exportedAt, householdId: household.id }) })
          try { browserStorage().setItem(browserImportedBy, actor) } catch { /* cloud receipt still prevents a duplicate import */ }
          setMessage('Browser data imported and reloaded from Supabase.')
          setSkipImport(true)
          setAppVersion((value) => value + 1)
        })}>Import browser data</button>
        <button type="button" disabled={busy} onClick={() => setSkipImport(true)}>Continue with cloud data</button>
      </div>
    </main> : <App key={`${household.id}:${appVersion}`}/>}
  </>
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
  if (session === undefined) return <main className="content-page account-entry"><p role="status">{error || 'Checking your session…'}</p></main>
  return session ? <SignedIn key={session.user.id} client={client} actor={session.user.id} email={session.user.email ?? 'Signed in'}/> : <SignIn client={client}/>
}

export function AccountApp() {
  if (cloudConfigurationError) return <main className="content-page account-entry"><h1>Account configuration needs attention</h1>
    <p>Set the dedicated Supabase URL and publishable API key in the Pages build configuration.</p></main>
  return supabase ? <ConnectedApp client={supabase}/> : <>
    <div className="account-bar">Browser workspace · Cloud accounts are awaiting project setup.</div>
    <App/>
  </>
}
