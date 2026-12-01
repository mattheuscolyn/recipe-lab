import { appStorage, usingCloudStorage } from '../cloud/storage'
import { useState, type ChangeEvent } from 'react'
import { exportHousehold, restoreHousehold, reviewHouseholdImport } from '../domain/householdTransfer'

export function HouseholdTransfer() {
  const [review, setReview] = useState<ReturnType<typeof reviewHouseholdImport> | null>(null)
  const [downloaded, setDownloaded] = useState(false)
  const [status, setStatus] = useState('')
  const download = () => {
    try {
      const now = new Date().toISOString()
      const url = URL.createObjectURL(new Blob([exportHousehold(appStorage(), now)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `recipe-lab-household-${now.slice(0, 10)}.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setDownloaded(true)
      setStatus('Household backup downloaded. Transfer it privately to your other device.')
    } catch { setStatus('This browser could not export household data.') }
  }
  const open = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''
    setReview(null)
    setDownloaded(false)
    try {
      setReview(reviewHouseholdImport(appStorage(), await file.text()))
      setStatus('')
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not open household backup.') }
  }
  const restore = () => {
    if (!review) return
    try {
      restoreHousehold(appStorage(), review, downloaded)
      window.location.reload()
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not restore household backup.') }
  }
  return <div className="household-transfer">
    <strong>Move your household data</strong>
    <p>Download recipes, reviews, pantry, prices, meal history, saved weeks, and shopping progress in one file.</p>
    <div className="section-jumps"><button type="button" onClick={download}>Download household backup</button>
      {!usingCloudStorage() ? <label className="button-label">Open household backup<input aria-label="Open household backup" type="file" accept=".json,application/json" onChange={(event) => void open(event)}/></label> : null}
    </div>
    {review ? <div>
      <p>Backup created {new Date(review.backup.exportedAt).toLocaleString()}.</p>
      {review.conflicts.length ? <>
        <p role="alert">{review.conflicts.length} data groups differ from this browser. Importing uses the backup as one snapshot because merging shopping and cooking records could count inventory twice. Download a backup of this browser so you can restore it later.</p>
        <button type="button" onClick={download}>Back up this browser first</button>
      </> : <p>This backup can be imported without replacing different data.</p>}
      <div className="section-jumps"><button type="button" className="primary" disabled={Boolean(review.conflicts.length) && !downloaded} onClick={restore}>{review.conflicts.length ? 'Replace with household backup' : 'Import household backup'}</button>
        <button type="button" onClick={() => setReview(null)}>Cancel import</button></div>
    </div> : null}
    <p role="status">{status}</p>
  </div>
}
