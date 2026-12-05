import { WORKSPACE_MEAL_FEEDBACK_KEY, WORKSPACE_REVISION_KEY } from '../domain/workspaceKeys'
import { PRODUCT_METADATA_KEY } from '../domain/barcode'
export const personalNotesKey = 'recipe-lab.personal-recipe-notes.v1'
export const curationKey = 'recipe-lab.recipe-curation.v1'
export const migrationReceiptKey = 'recipe-lab.cloud-import.v1'
export const recipePhotosKey = 'recipe-lab.recipe-photos.v1'
export const sharedRatingsKey = 'recipe-lab.shared-ratings.read-only'
export const sharedRecipeCatalogKey = 'recipe-lab.shared-catalog.read-only'

export const householdKeys = [
  'recipe-lab.personal.v1', 'recipe-lab.personal.v3',
  'recipe-lab.personal.v3.accepted-week', 'recipe-lab.personal.v3.accepted-week.pending',
  'recipe-lab.personal-recipes.v1', 'recipe-lab.personal-recipes.v1.import-pending',
  PRODUCT_METADATA_KEY, 'recipe-lab.weekly-operations.v1', 'recipe-lab.local-prices.v1',
  'recipe-lab.household-prep-reviews.v1', 'recipe-lab.household-settings.v1',
  'recipe-lab.eating-history.v1', 'recipe-lab.generated-grocery-checks.v1',
  'recipe-lab.prep-checklist.v1', curationKey, recipePhotosKey,
] as const

export const privateKeys = [WORKSPACE_MEAL_FEEDBACK_KEY, 'recipe-lab.recipe-feedback.v1', personalNotesKey, migrationReceiptKey] as const
const writable = new Set<string>([...householdKeys, ...privateKeys])
export type Records = Record<string, string>
export type RecordChange = { key: string; before: string | null; after: string | null }
export type CloudStatus = 'saved' | 'saving' | 'error' | 'conflict'
export type CloudBackend = {
  read: () => Promise<Records>
  commit: (changes: RecordChange[], initialImport?: boolean, expectedRevision?: string) => Promise<void | string>
}

export function browserStorage(): Storage {
  return window.localStorage
}

let accountStorage: CloudStorage | null = null
export function appStorage(): Storage {
  if (accountStorage) return accountStorage
  if (import.meta.env.MODE === 'test') return browserStorage()
  throw new Error('Sign in to access recipe data.')
}
export function activateAccountStorage(storage: CloudStorage | null) {
  accountStorage = storage
}
export function activeCloudAccount() {
  return accountStorage?.account
}

export function usingCloudStorage() {
  return accountStorage !== null
}

export class CloudStorage implements Storage {
  private base: Map<string, string>
  private values: Map<string, string>
  private task: Promise<void> | null = null
  private closed = false
  private status: CloudStatus = 'saved'
  private scheduled = false
  readonly account?: { user: string; household: string }
  private backend: CloudBackend
  private onStatus: (status: CloudStatus) => void

  constructor(records: Records, backend: CloudBackend, onStatus: (status: CloudStatus) => void, account?: CloudStorage['account']) {
    this.backend = backend
    this.onStatus = onStatus
    this.account = account
    this.base = new Map(Object.entries(records))
    this.values = new Map(this.base)
  }
  get length() { return this.values.size }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) {
    this.assertWritable(key)
    if (this.values.get(key) === value) return
    this.values.set(key, value)
    this.schedule()
  }
  removeItem(key: string) {
    this.assertWritable(key)
    if (this.values.delete(key)) this.schedule()
  }
  clear() {
    throw new Error('Account data must be removed through the relevant application controls.')
  }
  close() {
    this.closed = true
    this.base.clear()
    this.values.clear()
  }
  hasPending() { return this.changes().length > 0 || this.task !== null }

  async flush() {
    if (this.task) return this.task
    const changes = this.changes()
    if (this.closed || !changes.length) return
    this.report('saving')
    this.task = (async () => {
      try {
        const expectedRevision = this.base.get(WORKSPACE_REVISION_KEY)
        const revision = expectedRevision
          ? await this.backend.commit(changes, false, expectedRevision)
          : await this.backend.commit(changes)
        if (this.closed) return
        if (revision) {
          this.base.set(WORKSPACE_REVISION_KEY, revision)
          this.values.set(WORKSPACE_REVISION_KEY, revision)
        }
        for (const { key, after } of changes) {
          if (after === null) this.base.delete(key)
          else this.base.set(key, after)
        }
        this.report(this.changes().length ? 'saving' : 'saved')
      } catch (error) {
        if (!this.closed) this.report(error instanceof CloudConflict ? 'conflict' : 'error')
        throw error
      } finally {
        this.task = null
      }
      if (!this.closed && this.changes().length) await this.flush()
    })()
    return this.task
  }

  async reload(discardPending = false) {
    if (this.task || (this.hasPending() && !discardPending)) throw new Error('Save or recover pending changes first.')
    const records = await this.backend.read()
    if (this.closed) return
    if (this.task || (this.hasPending() && !discardPending)) throw new Error('A save started during reload.')
    this.base = new Map(Object.entries(records))
    this.values = new Map(this.base)
    this.report('saved')
  }

  async importInitial(records: Records) {
    if (this.hasPending()) throw new Error('Save pending changes before importing.')
    const changes = Object.entries(records).flatMap(([key, after]) => {
      this.assertWritable(key)
      const before = this.getItem(key)
      return before === after ? [] : [{ key, before, after }]
    })
    await this.backend.commit(changes, true)
    await this.reload()
  }

  private changes(): RecordChange[] {
    return [...new Set([...this.base.keys(), ...this.values.keys()])].flatMap((key) => {
      const before = this.base.get(key) ?? null
      const after = this.values.get(key) ?? null
      return before === after ? [] : [{ key, before, after }]
    })
  }
  private assertWritable(key: string) {
    if (this.closed) throw new Error('This account workspace has closed.')
    if (!writable.has(key)) throw new Error('This record is outside the account workspace.')
  }
  private report(status: CloudStatus) {
    this.status = status
    this.onStatus(status)
  }
  private schedule() {
    if (this.scheduled || this.status === 'conflict' || this.status === 'error') return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      void this.flush().catch(() => { /* the account status exposes the pending changes */ })
    })
  }
}

export class CloudConflict extends Error {}
