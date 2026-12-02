import { useState } from 'react'
import { FROZEN_GUIDANCE, RICE_GUIDANCE, STORAGE_GUIDANCE, loadPrepReviews, recipeContainsRice, savePrepReviews, type PrepReview } from '../domain/householdPrepReview'
import type { RecipeV3 } from '../domain/recipeV3'

export function HouseholdPrepReview({ recipes, effectiveReviews, onSaved }: { recipes: RecipeV3[]; effectiveReviews?: PrepReview[]; onSaved: (reviews: PrepReview[]) => void }) {
  const [open, setOpen] = useState(false)
  const [reviews, setReviews] = useState(loadPrepReviews)
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const applicable = effectiveReviews ?? reviews
  const prior = selected.length === 1 ? applicable.find((review) => review.recipeId === selected[0] && recipes.some(({ identity }) => identity.recipeId === review.recipeId && identity.revisionId === review.revisionId)) : undefined
  const filtered = recipes.filter(({ identity }) => identity.title.toLowerCase().includes(query.trim().toLowerCase()))
  return <details className="bulk-review" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Review recipes for Sunday prep and office lunches</summary>
    {open ? <>
    <p>Review dishes you have cooked. Select several only when the same handling, portions, and serving details really apply. Fully cooked batches can feed later meals. Chopped or measured ingredients are prep aids, not ready meals.</p>
    <p><a href={STORAGE_GUIDANCE} target="_blank" rel="noreferrer">USDA leftover storage ↗</a> · <a href={FROZEN_GUIDANCE} target="_blank" rel="noreferrer">USDA reheating from frozen ↗</a> · <a href={RICE_GUIDANCE} target="_blank" rel="noreferrer">Rice handling guidance ↗</a></p>
    <label>Find enabled recipes <input value={query} onChange={(event) => setQuery(event.target.value)}/></label>
    <div className="bulk-review-list">
      {filtered.map(({ identity }) => <article key={identity.recipeId}><label>
        <input type="checkbox" checked={selected.includes(identity.recipeId)} onChange={(event) => { setConfirmed(false); setSelected((ids) => event.target.checked ? [...ids, identity.recipeId] : ids.filter((id) => id !== identity.recipeId)) }}/>
        {' '}{identity.title}
      </label> · {reviews.some((review) => review.revisionId === identity.revisionId && review.recipeId === identity.recipeId) ? 'Reviewed for this revision' : applicable.some((review) => review.revisionId === identity.revisionId) ? 'Previous handling review applies to this unchanged recipe' : 'Fresh use only'}</article>)}
      {!filtered.length ? <p>Enable a recipe for fresh use first, or try another search.</p> : null}
    </div>
    {selected.length ? <form className="prep-review-form" key={prior?.reviewedAt ?? 'new-review'} onSubmit={(event) => {
      event.preventDefault()
      if (!confirmed) return
      const data = new FormData(event.currentTarget)
      const reviewedAt = new Date().toISOString()
      try {
        const records = recipes.filter(({ identity }) => selected.includes(identity.recipeId)).map(({ identity, requirements }) => ({
          recipeId: identity.recipeId, revisionId: identity.revisionId, reviewedAt,
          prep: data.has('prep'), lunch: data.has('lunch'), lowOdor: data.has('lowOdor'),
          rice: data.has('rice') || recipeContainsRice({ identity, requirements }),
          freezer: data.has('freezer'),
          fridgeHours: Number(data.get('fridge')),
          quality: data.get('quality') as PrepReview['quality'],
          assembly: data.get('assembly') as PrepReview['assembly'],
          reheat: data.get('reheat') as PrepReview['reheat'],
          activeMinutes: Number(data.get('active')), elapsedMinutes: Number(data.get('elapsed')),
          instructions: String(data.get('instructions') ?? ''),
        }))
        savePrepReviews(records)
        const next = loadPrepReviews()
        setReviews(next); onSaved(next); setSelected([]); setConfirmed(false)
        setMessage(`Saved handling and service review for ${records.length} recipe${records.length === 1 ? '' : 's'}.`)
      } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save prep review.') }
    }}>
      <label><input name="prep" type="checkbox" defaultChecked={prior?.prep}/> Good as a fully cooked make-ahead batch</label>
      <label>Leftover quality <select name="quality" defaultValue={prior?.quality ?? ''} required><option value="">Choose</option><option value="good">Good</option><option value="acceptable">Acceptable</option><option value="poor">Poor</option></select></label>
      <label>Refrigerated planning limit <select name="fridge" defaultValue={prior?.fridgeHours ?? 0}><option value={0}>Do not plan refrigerated</option>{[24,48,72,96].map((hours) => <option key={hours} value={hours}>{hours} hours</option>)}</select></label>
      <label><input name="freezer" type="checkbox" defaultChecked={prior?.freezer}/> Can freeze promptly, keep frozen through transport and at work, and reheat directly from frozen with the method below</label>
      <label><input name="rice" type="checkbox" defaultChecked={prior?.rice}/> Contains cooked rice (24-hour fridge cap, freezing excluded here)</label>
      <label><input name="lunch" type="checkbox" defaultChecked={prior?.lunch}/> Suitable for packed lunch (leave unchecked to exclude)</label>
      <label><input name="lowOdor" type="checkbox" defaultChecked={prior?.lowOdor}/> Low odor at the office</label>
      <label>Assembly at lunch <select name="assembly" defaultValue={prior?.assembly ?? ''} required><option value="">Choose</option><option value="none">Eat from the container</option><option value="simple">Simple finishing</option><option value="intensive">Messy or substantial assembly</option></select></label>
      <label>Reheating <select name="reheat" aria-label="Reheating" defaultValue={prior?.reheat ?? ''} required><option value="">Choose</option><option value="not-needed">Serve cold</option><option value="suitable">Reheats well</option><option value="unsuitable">Reheating unsuitable</option></select></label>
      <label>Hands-on serving minutes <input name="active" type="number" min="0" max="60" defaultValue={prior?.activeMinutes} required/></label>
      <label>Total serving minutes, including reheating <input name="elapsed" type="number" min="0" max="120" defaultValue={prior?.elapsedMinutes} required/></label>
      <label>Storage, reheating and finishing instructions <textarea name="instructions" minLength={10} maxLength={240} defaultValue={prior?.instructions} required/></label>
      <label><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)}/> I checked these instructions and timings for every selected dish, including safe cooling and cold transport.</label>
      <button className="primary" type="submit" disabled={!confirmed}>Save prep review for {selected.length} selected</button>
    </form> : null}
    {message ? <p role="status">{message}</p> : null}
    </> : null}
  </details>
}
