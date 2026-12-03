import { useRef, useState, type FormEvent } from 'react'
import { RecipeFeedbackPanel } from './RecipeFeedback'
import type { CanonicalIngredient } from '../domain/catalog'
import type { PantryLot } from '../domain/personalData'
import { localDateForInstant } from '../domain/planningV3'
import type { AcceptedWeekPlan } from '../domain/weekDraftAcceptanceV3'
import { discardPrepared, recordBatchPreparation, recordMealEaten, recordMealFeedback, remainingPrepared, type MealFeedback, type UpdateWeeklyOperations, type WeeklyOperations } from '../domain/weeklyOperations'

function localFormTime(instant = new Date().toISOString()) {
  const time = new Date(instant)
  return new Date(time.getTime() - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

const feedbackChoices = [[null, 'No opinion recorded'], ['loved', 'Loved it'], ['liked', 'Liked it'], ['okay', 'It was okay'], ['disliked', 'Didn’t like it']] as const
const displayAmount = (amount: number) => Number(amount.toFixed(3))

function Feedback({ value, onSave }: { value: MealFeedback; onSave: (feedback: MealFeedback) => void }) {
  const [feedback, setFeedback] = useState(value)
  return <form className="cycle-fields" onSubmit={(event) => { event.preventDefault(); onSave(feedback) }}>
    {(['personA', 'personB'] as const).map((person, index) => <label key={person}>Person {index + 1}
      <select value={feedback[person] ?? ''} onChange={(event) => setFeedback({ ...feedback, [person]: event.target.value || null })}>
        {feedbackChoices.map(([value, label]) => <option key={label} value={value ?? ''}>{label}</option>)}
      </select>
    </label>)}
    <label className="check-label"><input type="checkbox" checked={feedback.notForLunch} onChange={(event) => setFeedback({ ...feedback, notForLunch: event.target.checked })}/> Don’t recommend it for lunch</label>
    <label className="check-label"><input type="checkbox" checked={feedback.makeAgain} onChange={(event) => setFeedback({ ...feedback, makeAgain: event.target.checked })}/> Would make again</label>
    <button type="submit">Save meal feedback</button>
  </form>
}

export function WeeklyCooking({ plan, operations, pantry, ingredients, onUpdate }: {
  plan: AcceptedWeekPlan
  operations: WeeklyOperations
  pantry: PantryLot[]
  ingredients: CanonicalIngredient[]
  onUpdate: UpdateWeeklyOperations
}) {
  const firstZone = plan.request.mealRequirements[0]?.timeZone ?? 'UTC'
  const today = localDateForInstant(new Date().toISOString(), firstZone)
  const dates = [...new Set([
    ...plan.draft.cookEvents.map(({ intendedAt }) => localDateForInstant(intendedAt, firstZone)),
    ...plan.draft.meals.filter(({ status }) => status === 'planned').map(({ date }) => date),
  ])].sort()
  const [selected, setSelected] = useState(() => dates.includes(today) ? today : dates.find((date) => date >= today) ?? dates.at(-1))
  const [status, setStatus] = useState('')
  const statusRef = useRef<HTMLParagraphElement>(null)
  const date = selected && dates.includes(selected) ? selected : dates[0]
  const titles = new Map(plan.request.recipeSnapshot.map(({ identity }) => [identity.revisionId, identity.title]))
  const run = (message: string, update: Parameters<UpdateWeeklyOperations>[0]) => {
    try { onUpdate(update); setStatus(message); window.requestAnimationFrame(() => statusRef.current?.focus({ preventScroll: true })) }
    catch (error) { setStatus(error instanceof Error ? error.message : 'Could not save the cooking record.') }
  }
  const read = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); return new FormData(event.currentTarget) }
  const timestamp = (data: FormData, key: string) => new Date(String(data.get(key))).toISOString()
  return <section id="daily-cooking" className="weekly-cycle" aria-label="Daily cooking">
    <h2>Daily cooking</h2>
    <p>Confirm what you prepared and ate. Only confirmed cooking deducts the planned ingredient amounts from Pantry.</p>
    <p>Times use this device’s local time. Meal dates follow the time zone in the saved plan.</p>
    {date ? <label className="cycle-date">Cooking and meals for <select value={date} onChange={(event) => { setSelected(event.target.value); setStatus('') }}>
      {dates.map((day) => <option key={day} value={day}>{new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</option>)}
    </select></label> : <p>Save a plan with meals to start a cooking log.</p>}
    <p ref={statusRef} role="status" tabIndex={-1}>{status}</p>
    <div className="cycle-grid">
      {plan.draft.cookEvents.filter(({ intendedAt }) => localDateForInstant(intendedAt, firstZone) === date).map((event) => {
        const batch = plan.draft.batches.find(({ batchId }) => batchId === event.batchId)!
        const dueForStorage = plan.draft.allocations.some(({ source, service }) => source.kind === 'planned-batch' && source.batchId === batch.batchId && service === 'refrigerated-leftover')
        const frozenOutput = plan.draft.allocations.filter(({ source, service }) => source.kind === 'planned-batch' && source.batchId === batch.batchId && service === 'frozen-leftover').reduce((sum, allocation) => sum + allocation.amount.amount, 0)
        const recipe = plan.request.recipeSnapshot.find(({ identity }) => identity.revisionId === batch.recipeRevisionId)
        const canStore = recipe?.suitability.reviewState !== 'unknown' && recipe?.suitability.storageModes.some(({ mode, confidence, evidenceIds, maxDurationHours }) => mode === 'refrigerated' && ['reported', 'reviewed'].includes(confidence) && evidenceIds.length && maxDurationHours !== null)
        const cooked = operations.cooked[batch.batchId]
        const unit = batch.plannedOutput.kind === 'discrete-item' ? batch.plannedOutput.itemName : batch.plannedOutput.kind === 'fixed-portion' ? 'fixed portions' : 'source servings'
        return <article key={event.cookEventId}>
          <strong>Prepare · {titles.get(batch.recipeRevisionId)}</strong>
          {recipe && !recipe.source.canonicalUrl.includes('.invalid/') ? <p><a href={recipe.source.canonicalUrl} target="_blank" rel="noreferrer">Open recipe source</a></p> : null}
          {cooked ? <><p>Prepared {new Date(cooked.completedAt).toLocaleString()} · {cooked.output.amount} {unit}</p>
            {cooked.notices.length ? <ul>{cooked.notices.map((notice) => <li key={notice}>{notice}</li>)}</ul> : null}
          </> : <details><summary>Record preparation</summary>
            <form className="cycle-fields" onSubmit={(event) => {
              const data = read(event)
              run('Batch prepared. Pantry updated.', (current) => recordBatchPreparation(current, pantry, plan, ingredients, {
                batchId: batch.batchId, amount: Number(data.get('yield')), completedAt: timestamp(data, 'completed'),
                storageStartedAt: data.get('chilled') ? timestamp(data, 'chilled') : null,
                frozen: data.get('frozen-at') ? { startedAt: timestamp(data, 'frozen-at'), amount: Number(data.get('frozen-amount')) } : undefined,
                now: new Date().toISOString(),
              }))
            }}>
              <label>Actual yield ({unit}) <input name="yield" type="number" min={batch.plannedOutput.kind === 'discrete-item' ? '1' : '0.01'} step={batch.plannedOutput.kind === 'discrete-item' ? '1' : 'any'} defaultValue={batch.plannedOutput.amount} required/></label>
              <label>Completed at <input name="completed" type="datetime-local" defaultValue={localFormTime()} required/></label>
              {canStore ? <label>First refrigerated at {dueForStorage ? '(for planned leftovers)' : '(if keeping leftovers)'}<input name="chilled" type="datetime-local"/></label> : null}
              {canStore ? <small>Enter when you put the unfrozen remainder into the refrigerator. Record it only if you chilled it promptly and followed the reviewed handling instructions.</small> : null}
              {frozenOutput > 0 ? <>
                <label>First frozen at <input name="frozen-at" type="datetime-local"/></label>
                <label>Actual frozen yield ({unit}) <input name="frozen-amount" type="number" min="0" step={batch.plannedOutput.kind === 'discrete-item' ? '1' : 'any'} defaultValue={frozenOutput}/></label>
                <small>Leave the time blank if you did not freeze it. Frozen lunches will need another option.</small>
              </> : null}
              <button type="submit" className="primary">Confirm batch prepared</button>
            </form>
          </details>}
        </article>
      })}
      {plan.draft.meals.filter((meal) => meal.date === date && meal.status === 'planned').map((meal) => {
        const eaten = operations.eaten[meal.mealRequirementId]
        const allocation = plan.draft.allocations.find(({ allocationId }) => allocationId === meal.allocationId)
        const cooked = allocation?.source.kind === 'planned-batch' ? operations.cooked[allocation.source.batchId] : null
        return <article key={meal.mealRequirementId}>
          <strong>{meal.meal} · {titles.get(meal.recipeRevisionId ?? '')}</strong>
          {eaten ? <><p>Ate {eaten.portions} {eaten.portions === 1 ? 'portion' : 'portions'}</p><details><summary>Meal feedback</summary>
            {meal.recipeId ? <RecipeFeedbackPanel recipeId={meal.recipeId}/> : null}
            <Feedback value={eaten.feedback} onSave={(feedback) => run('Meal feedback saved.', (current) => recordMealFeedback(current, meal.mealRequirementId, feedback))}/>
          </details></> : cooked ? <details><summary>Record portions eaten</summary>
            <form className="cycle-fields" onSubmit={(event) => {
              const data = read(event)
              run('Meal recorded. Recommendations now use your eating history.', (current) => recordMealEaten(current, plan, {
                requirementId: meal.mealRequirementId, portions: Number(data.get('portions')), servedAt: timestamp(data, 'served'), now: new Date().toISOString(),
              }))
            }}>
              <label>Portions eaten <input name="portions" type="number" min="1" max={meal.requestedPortions} defaultValue={meal.requestedPortions} required/></label>
              <label>Eaten at <input name="served" type="datetime-local" defaultValue={localFormTime()} required/></label>
              <button type="submit" className="primary">Confirm meal eaten</button>
            </form>
          </details> : <p>Confirm batch preparation first.</p>}
        </article>
      })}
    </div>
  </section>
}

export function PreparedRemainders({ operations, onUpdate }: { operations: WeeklyOperations; onUpdate: UpdateWeeklyOperations }) {
  const [now] = useState(() => Date.now())
  const [confirm, setConfirm] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const entries = Object.entries(operations.cooked).flatMap(([id, entry]) => (['other', 'frozen'] as const).flatMap((compartment) => {
    const remaining = remainingPrepared(operations, id, compartment)
    return remaining ? [{ id, key: `${id}:${compartment}`, entry, compartment, remaining }] : []
  }))
  return <section className="weekly-cycle" aria-label="Prepared food remaining"><h2>Prepared food remaining</h2>
    <p>Only portions within their confirmed, reviewed storage windows count as usable leftovers.</p>
    {!entries.length && <p>No remaining prepared portions recorded.</p>}
    <p role="status">{status}</p>
    <div className="cycle-grid">{entries.map(({ id, key, entry, compartment, remaining }) => {
      const cutoff = compartment === 'frozen' ? entry.frozen?.until : entry.refrigeratedUntil
      const storedAt = compartment === 'frozen' ? entry.frozen?.startedAt : entry.storageStartedAt
      const stored = cutoff && storedAt && now >= Date.parse(storedAt)
      const usable = stored && now <= Date.parse(cutoff)
      const unit = entry.output.kind === 'discrete-item' ? entry.output.itemName : entry.output.kind === 'fixed-portion' ? 'fixed portions' : 'source servings'
      return <article key={key}><strong>{entry.title}{compartment === "frozen" ? " · frozen" : ""}</strong><p>{displayAmount(remaining)} {unit} remaining · {usable ? `Use by ${new Date(cutoff!).toLocaleString()}` : stored ? 'Past reviewed window · likely waste' : 'Storage unconfirmed · review or discard'}</p>
        {confirm === key ? <div className="section-jumps"><button type="button" onClick={() => {
          try { onUpdate((current) => discardPrepared(current, id, compartment)); setConfirm(null); setStatus(`Discarded remaining ${entry.title}.`) }
          catch (error) { setStatus(error instanceof Error ? error.message : 'Could not save disposal.') }
        }}>Confirm discard</button><button type="button" onClick={() => setConfirm(null)}>Cancel</button></div> : <button type="button" onClick={() => setConfirm(key)}>Discard remainder</button>}
      </article>
    })}</div>
  </section>
}
