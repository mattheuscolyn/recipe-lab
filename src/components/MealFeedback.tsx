import { useState } from 'react'
import { RecipeFeedbackPanel } from './RecipeFeedback'
import { loadEatingHistory, loadRecipeFeedback, saveEatingHistory, toggleRecipeFeedback, type RecordedMeal } from '../domain/householdPlanning'

export function MealFeedback({ mealId, recipeId, onChange, planningOnly = false }: { mealId: string; recipeId: string; onChange?: () => void; planningOnly?: boolean }) {
  const id = `${mealId}:${recipeId}`
  const [record, setRecord] = useState(() => planningOnly ? undefined : loadEatingHistory().find((item) => item.id === id))
  const [preferences, setPreferences] = useState(loadRecipeFeedback)
  const [time, setTime] = useState('')
  const [message, setMessage] = useState('')
  const recordMeal = (feedback: RecordedMeal['feedback']) => {
    try {
      const date = time ? new Date(time) : record ? new Date(record.servedAt) : new Date()
      if (date.getTime() > Date.now()) throw new Error('Choose a time when the meal already happened.')
      const entry = { id, recipeId, servedAt: date.toISOString(), feedback }
      saveEatingHistory(entry); setRecord(entry); onChange?.()
      setMessage('Meal recorded.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not record meal.') }
  }
  const preference = (kind: 'disliked' | 'notForLunch') => {
    try { toggleRecipeFeedback(recipeId, kind); setPreferences(loadRecipeFeedback()); onChange?.(); setMessage('Preference saved.') }
    catch { setMessage('Could not save preference.') }
  }
  return <details className="meal-feedback">
    <summary>{planningOnly ? 'Recipe preferences' : record ? 'Meal recorded · edit feedback' : 'Meal feedback'}</summary>
    <div className="generated-actions">
      <button type="button" aria-pressed={preferences.disliked.includes(recipeId)} onClick={() => preference('disliked')}>I dislike this recipe</button>
      <button type="button" aria-pressed={preferences.notForLunch.includes(recipeId)} onClick={() => preference('notForLunch')}>Not suitable for lunch</button>
    </div>
    {!planningOnly ? <><label>{record ? 'Correct the recorded meal time' : 'Actual meal time (defaults to now)'}<input type="datetime-local" value={time} onChange={(event) => setTime(event.target.value)}/></label>
    <div className="generated-actions">
      <button type="button" onClick={() => recordMeal('eaten')}>I ate it</button>
      <button type="button" onClick={() => recordMeal('cooked')}>I cooked it</button>
      <button type="button" onClick={() => recordMeal('liked')}>Cooked and liked it</button>
      <button type="button" onClick={() => recordMeal('disliked')}>Cooked and disliked it</button>
      {record ? <button type="button" onClick={() => {
        try { saveEatingHistory({ id }); setRecord(undefined); setMessage('Meal record removed.'); onChange?.() }
        catch { setMessage('Could not remove the meal record.') }
      }}>Undo meal record</button> : null}
    </div>
    {record ? <small>{new Date(record.servedAt).toLocaleString()} · {record.feedback}</small> : null}
    </> : null}
    <RecipeFeedbackPanel recipeId={recipeId} onChange={onChange}/>
    {message ? <small role="status">{message}</small> : null}
  </details>
}
