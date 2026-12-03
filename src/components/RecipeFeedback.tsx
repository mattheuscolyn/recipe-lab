import { useEffect, useState, type ReactNode } from 'react'
import { activeCloudAccount } from '../cloud/storage'
import { readRecipeFeedback, writeRecipeFeedback, type FeedbackChange, type RecipeFeedback } from '../cloud/recipeFeedback'

function FeedbackEditor({ recipeId, onState, fallback, settings }: {
  recipeId: string
  onState?: () => void
  fallback?: ReactNode
  settings?: ReactNode
}) {
  const [entry, setEntry] = useState<RecipeFeedback | null>()
  const [loadCount, setLoadCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [message, setMessage] = useState('')
  const [rating, setRating] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [edit, setEdit] = useState<{ id: string; body: string; version: string } | null>(null)

  useEffect(() => {
    let current = true
    void readRecipeFeedback(recipeId).then((data) => {
      if (!current) return
      setEntry(data)
      setRating(data?.people.find(({ id }) => id === data.actor)?.stars ?? null)
    }).catch(() => { if (current) setLoadError(true) })
    return () => { current = false }
  }, [recipeId, loadCount])

  const refresh = () => {
    setEntry(undefined)
    setEdit(null)
    setLoadError(false)
    setMessage('')
    setLoadCount((count) => count + 1)
  }
  const save = async (change: FeedbackChange, confirmation: string) => {
    setBusy(true)
    setMessage('')
    try {
      await writeRecipeFeedback(recipeId, change)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Feedback could not be saved.')
      setBusy(false)
      return
    }
    if (change.action === 'add') setDraft('')
    setEdit(null)
    try {
      const current = await readRecipeFeedback(recipeId)
      setEntry(current)
      setRating(current?.people.find(({ id }) => id === current.actor)?.stars ?? null)
      onState?.()
      setMessage(confirmation)
    } catch {
      setEntry(undefined)
      setLoadError(true)
      setMessage('Feedback saved. Refresh to see the latest changes.')
    } finally {
      setBusy(false)
    }
  }

  if (loadError) return <p role="status">{message || 'Recipe feedback could not be loaded.'} <button type="button" onClick={refresh}>Retry</button></p>
  if (entry === undefined) return <p role="status">Loading recipe feedback…</p>
  if (entry === null) return fallback ?? <p>Recipe feedback is unavailable for this account or recipe.</p>
  const own = entry.people.find(({ id }) => id === entry.actor)
  if (!own) return <p>Recipe feedback is unavailable.</p>
  return <div className="cycle-fields recipe-feedback">
    <p>Signed in as <strong>{own.name}</strong> · {entry.shared ? 'Shared recipe feedback' : 'Private until a matching recipe is confirmed'}</p>
    <ul className="feedback-ratings" aria-label="Recipe ratings">
      {entry.people.map((person) => <li key={person.id}>
        <strong>{person.name}</strong>{' · '}
        {person.stars === null ? 'Not rated' : <span role="img" aria-label={`${person.stars} out of 5 stars`}>{'★'.repeat(person.stars)}{'☆'.repeat(5 - person.stars)}</span>}
      </li>)}
    </ul>
    <form className="cycle-fields" onSubmit={(event) => {
      event.preventDefault()
      if (rating !== null) void save({ action: 'rating', stars: rating, expected: own.version }, 'Rating saved.')
    }}>
      <label>Your rating <select value={rating ?? ''} disabled={busy} onChange={(event) => setRating(Number(event.target.value) || null)}>
        <option value="" disabled>Not rated</option>
        {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value} {value === 1 ? 'star' : 'stars'}</option>)}
      </select></label>
      <div className="generated-actions">
        <button type="submit" disabled={busy || rating === null || rating === own.stars}>Save rating</button>
        <button type="button" disabled={busy || own.stars === null} onClick={() => void save({ action: 'rating', stars: null, expected: own.version }, 'Rating cleared.')}>Clear rating</button>
      </div>
    </form>
    {entry.notes.length ? <ul className="feedback-notes" aria-label="Recipe notes">{entry.notes.map((note) => <li key={note.id}>
      <small>{note.author}{note.createdAt ? <> · <time dateTime={note.createdAt}>{new Date(note.createdAt).toLocaleDateString()}</time></> : ' · Date not recorded'}{note.updatedAt ? ' · Edited' : ''}</small>
      {edit?.id === note.id ? <form className="cycle-fields" onSubmit={(event) => {
        event.preventDefault()
        void save({ action: 'edit', note_id: edit.id, expected: edit.version, body: edit.body }, 'Note updated.')
      }}>
        <label>Edit your note<textarea value={edit.body} required maxLength={1500} disabled={busy} onChange={(event) => setEdit({ ...edit, body: event.target.value })}/></label>
        <div className="generated-actions">
          <button type="submit" disabled={busy || !edit.body.trim()}>Save changes</button>
          <button type="button" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
        </div>
      </form> : <><p>{note.body}</p>
        {note.authorId === entry.actor && note.version ? <div className="generated-actions">
          <button type="button" disabled={busy} onClick={() => setEdit({ id: note.id, body: note.body, version: note.version! })}>Edit note</button>
          <button type="button" disabled={busy} onClick={() => void save({ action: 'delete', note_id: note.id, expected: note.version! }, 'Note deleted.')}>Delete note</button>
        </div> : null}
      </>}
    </li>)}</ul> : <p>No recipe notes yet.</p>}
    <form className="cycle-fields" onSubmit={(event) => {
      event.preventDefault()
      if (draft.trim()) void save({ action: 'add', body: draft }, 'Note added.')
    }}>
      <label>Add a recipe note<textarea value={draft} required maxLength={1500} disabled={busy} onChange={(event) => setDraft(event.target.value)}/></label>
      <div className="generated-actions">
        <button type="submit" disabled={busy || !draft.trim()}>Add note</button>
        <button type="button" disabled={busy} onClick={refresh}>Refresh feedback</button>
      </div>
    </form>
    <p role="status">{message}</p>
    {settings}
  </div>
}

export function RecipeFeedbackPanel({ recipeId, onChange, fallback, settings }: {
  recipeId: string
  onChange?: () => void
  fallback?: ReactNode
  settings?: ReactNode
}) {
  const account = activeCloudAccount()
  const [open, setOpen] = useState(false)
  if (!account) return fallback ?? null
  return <details className="recipe-notes" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Recipe notes and ratings</summary>
    {open ? <FeedbackEditor key={`${account.user}:${recipeId}`} recipeId={recipeId} onState={onChange} fallback={fallback} settings={settings}/> : null}
  </details>
}
