import { afterEach, describe, expect, it } from 'vitest'
import { activateAccountStorage, appStorage, CloudConflict, CloudStorage, migrationReceiptKey, type CloudBackend, type Records } from './storage'
import { exportHousehold, reviewHouseholdImport } from '../domain/householdTransfer'
import { emptyPersonalData, PERSONAL_DATA_KEY } from '../domain/personalData'

const pantry = 'recipe-lab.weekly-operations.v1'
const week = 'recipe-lab.personal.v3.accepted-week'

function backend(initial: Records = {}): CloudBackend {
  const records = { ...initial }
  return {
    read: async () => ({ ...records }),
    commit: async (changes, initialImport) => {
      if (initialImport && Object.keys(records).length) throw new CloudConflict('Already initialized')
      for (const { key, before, after } of changes) {
        if (records[key] !== after && (records[key] ?? null) !== before) throw new CloudConflict('Stale copy')
      }
      for (const { key, after } of changes) {
        if (after === null) delete records[key]
        else records[key] = after
      }
    },
  }
}

afterEach(() => { activateAccountStorage(null); window.localStorage.clear() })

describe('account persistence', () => {
  it('switches to a hydrated account workspace without writing browser-local records', async () => {
    const remote = backend()
    const local = window.localStorage
    local.setItem(PERSONAL_DATA_KEY, JSON.stringify(emptyPersonalData()))
    const desktop = new CloudStorage(await remote.read(), remote, () => {})
    activateAccountStorage(desktop)
    expect(appStorage().getItem(PERSONAL_DATA_KEY)).toBeNull()
    const backup = exportHousehold(local, '2026-11-30T22:00:00.000Z')
    const validated = reviewHouseholdImport(desktop, backup)
    await desktop.importInitial({ ...validated.backup.records, [migrationReceiptKey]: '{"imported":true}' })
    desktop.setItem(pantry, '{"count":4}')
    await desktop.flush()
    expect(local.getItem(pantry)).toBeNull()
    const phone = new CloudStorage(await remote.read(), remote, () => {})
    expect(phone.getItem(pantry)).toBe('{"count":4}')
    expect(phone.getItem(PERSONAL_DATA_KEY)).toBe(local.getItem(PERSONAL_DATA_KEY))
    await expect(phone.importInitial({ [migrationReceiptKey]: '{"imported":false}' })).rejects.toThrow('Already initialized')
    desktop.close()
    activateAccountStorage(null)
    expect(appStorage()).toEqual(local)
  })

  it('preserves the entire pending operation when another device changes its saved week', async () => {
    const remote = backend({ [week]: '{"one":true}', [pantry]: '{"count":4}' })
    const statuses: string[] = []
    const desktop = new CloudStorage(await remote.read(), remote, (status) => statuses.push(status))
    const phone = new CloudStorage(await remote.read(), remote, () => {})
    phone.setItem(week, '{"phone":true}')
    await phone.flush()
    desktop.setItem(week, '{"desktop":true}')
    desktop.setItem(pantry, '{"count":2}')
    await expect(desktop.flush()).rejects.toThrow('Stale copy')
    expect(statuses.at(-1)).toBe('conflict')
    expect(desktop.getItem(pantry)).toBe('{"count":2}')
    expect((await remote.read())[pantry]).toBe('{"count":4}')
    await expect(desktop.reload()).rejects.toThrow('pending')
    await desktop.reload(true)
    expect(desktop.getItem(week)).toBe('{"phone":true}')
  })
})
