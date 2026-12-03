import { useId, useState } from 'react'
import { RecipeFeedbackPanel } from './RecipeFeedback'
import { activeCloudAccount } from '../cloud/storage'
import { loadEatingHistory } from '../domain/householdPlanning'
import { emptyRecipeNote, loadRecipeNotes, loadSharedRatings, saveRecipeNote, type RecipeNote } from '../domain/recipeNotes'
import { localDateForInstant } from '../domain/planningV3'

export function RecipeNotes({ recipeId, onSave }: { recipeId: string; onSave?: () => void }) {
  return <RecipeFeedbackPanel recipeId={recipeId} onChange={onSave}
    fallback={<LegacyRecipeNotes recipeId={recipeId} onSave={onSave}/>}
    settings={<LegacyRecipeNotes recipeId={recipeId} onSave={onSave} planningOnly/>}/>
}

function LegacyRecipeNotes({ recipeId, onSave, planningOnly = false }: { recipeId: string; onSave?: () => void; planningOnly?: boolean }) {
  const id = useId()
  const account = activeCloudAccount()
  const [message, setMessage] = useState('')
  const [initial] = useState(() => {
    try { return loadRecipeNotes()[recipeId] ?? emptyRecipeNote } catch { return emptyRecipeNote }
  })
  const [note, setNote] = useState(initial)
  const [share, setShare] = useState(() => Boolean(account && initial.sharedRatings[account.household]))
  const [ratings] = useState(() => {
    try { return loadSharedRatings().filter((entry) => entry.recipeId === recipeId && entry.userId !== account?.user) } catch { return [] }
  })
  const [lastRecorded] = useState(() => {
    const last = loadEatingHistory().filter((entry) => entry.recipeId === recipeId).sort((a, b) => b.servedAt.localeCompare(a.servedAt))[0]
    return last ? localDateForInstant(last.servedAt, Intl.DateTimeFormat().resolvedOptions().timeZone) : null
  })
  const save = () => {
    try {
      const sharedRatings = { ...note.sharedRatings }
      if (account) {
        if (share && note.rating !== null) sharedRatings[account.household] = note.rating
        else delete sharedRatings[account.household]
      }
      if (planningOnly) {
        const existing = loadRecipeNotes()[recipeId] ?? emptyRecipeNote
        saveRecipeNote(recipeId, {
          ...existing, makeAgain: note.makeAgain, officeLunch: note.officeLunch,
          prepAhead: note.prepAhead, lastCooked: note.lastCooked,
        })
      } else {
        saveRecipeNote(recipeId, { ...note, sharedRatings })
      }
      onSave?.()
      setMessage('Recipe notes saved.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Recipe notes could not be saved.') }
  }
  return <details className="recipe-notes">
    <summary>{planningOnly ? 'Private planning preferences' : 'Notes and rating'}</summary>
    <div className="cycle-fields" role="group" aria-labelledby={id}>
      {planningOnly ? <p id={id}>These preferences apply to your kitchen.</p> : <><p id={id}>Your notes are private. Share your numeric rating with this kitchen if you choose.</p>
      <label>Overall rating <select value={note.rating ?? ''} onChange={(event) => setNote({ ...note, rating: Number(event.target.value) || null })}>
        <option value="">Unrated</option>
        {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value} / 5</option>)}
      </select></label>
      {account ? <label className="check-label"><input type="checkbox" checked={share} onChange={(event) => setShare(event.target.checked)}/> Share my rating with this kitchen</label> : null}
      {ratings.length ? <p>Other household ratings · {ratings.map(({ rating }) => `${rating}/5`).join(', ')}</p> : null}
      {([
        ['reaction', 'What I liked or disliked'], ['substitutions', 'Ingredient changes or substitutions'],
        ['preparation', 'Preparation notes'], ['handling', 'Storage and handling details'],
      ] as const).map(([field, label]) => <label key={field}>{label}<textarea value={note[field]} maxLength={1500} onChange={(event) => setNote({ ...note, [field]: event.target.value })}/></label>)}
      </>}
      <label className="check-label"><input type="checkbox" checked={note.makeAgain} onChange={(event) => setNote({ ...note, makeAgain: event.target.checked })}/> Would make again</label>
      {([['officeLunch', 'Good for office lunch'], ['prepAhead', 'Good for leftovers or advance prep']] as const).map(([field, label]) => <label key={field}>{label}
        <select value={note[field]} onChange={(event) => setNote({ ...note, [field]: event.target.value as RecipeNote[typeof field] })}>
          <option value="unknown">Haven’t decided</option><option value="yes">Yes</option><option value="no">No</option>
        </select>
      </label>)}
      <small>Use the planner’s prep review to confirm storage limits and packed-lunch handling.</small>
      <label>Last cooked date <input type="date" value={note.lastCooked ?? ''} onChange={(event) => setNote({ ...note, lastCooked: event.target.value || null })}/></label>
      {lastRecorded ? <small>Most recent cooking or eating log · {lastRecorded}</small> : null}
      <button type="button" onClick={save}>{planningOnly ? 'Save planning preferences' : 'Save recipe notes'}</button>
      <p role="status">{message}</p>
    </div>
  </details>
}
