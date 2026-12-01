import { appStorage } from '../cloud/storage'
import { useState } from 'react'
import type { PlanningRequest } from '../domain/generatorV3'
import type { WeekDraft } from '../domain/weekGeneratorV3'
import { STORAGE_GUIDANCE, FROZEN_GUIDANCE } from '../domain/householdPrepReview'
import { measuredEggUse } from '../domain/planningV3'
import { formatAmount, formatKitchenQuantity } from '../domain/units'

const storageKey = 'recipe-lab.prep-checklist.v1'
const readChecked = (): string[] => {
  try {
    const data: unknown = JSON.parse(appStorage().getItem(storageKey) ?? '[]')
    return Array.isArray(data) ? data.filter((item): item is string => typeof item === 'string') : []
  } catch { return [] }
}

export function PrepChecklist({ request, draft }: { request: PlanningRequest; draft: WeekDraft }) {
  const [checked, setChecked] = useState(readChecked)
  const [message, setMessage] = useState('')
  const timeZone = request.mealRequirements[0]?.timeZone ?? 'UTC'
  const time = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone })
  const weekDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone })
  const routes = draft.selectedRoutes.filter(({ cookingStartsAt }) => cookingStartsAt !== null).sort((left, right) => left.cookingStartsAt!.localeCompare(right.cookingStartsAt!))
  const shared = draft.groceryDemand.lines.filter((line) => new Set(line.contributions.map(({ batchId }) => batchId)).size > 1).slice(0, 8)
  const tick = (id: string, done: boolean) => {
    const next = readChecked().filter((item) => item !== id)
    if (done) next.push(id)
    try { appStorage().setItem(storageKey, JSON.stringify(next)); setChecked(next) }
    catch { setMessage('Could not save the checklist change in this browser.') }
  }
  const checkbox = (id: string, label: string) => <label className="prep-task"><input type="checkbox" checked={checked.includes(id)} onChange={(event) => tick(id, event.target.checked)}/>{label}</label>
  return <section className="prep-checklist" aria-label="Prep checklist">
    <h3>Sunday and weekday prep checklist</h3>
    <p>Checking a task records checklist progress. Confirm actual meals separately from the calendar.</p>
    {!routes.some((route) => weekDay.format(new Date(route.cookingStartsAt!)) === 'Sunday' && route.pattern === 'dedicated-prep') ? <p>This draft has no Sunday cook session. See the schedule below for weekday prep.</p> : null}
    {shared.length ? <details><summary>Group shared ingredients and supplies</summary>
      {checkbox(`${request.horizon.start}:supplies:${shared.map(({ canonicalIngredientId, total }) => `${canonicalIngredientId}:${total}`).join('|')}`, `Gather shared ingredients and containers: ${shared.map(({ name }) => name).join(', ')}.`)}
      <p>Gather supplies and measure shelf-stable ingredients separately for each batch. Setup time is unestimated. This task creates no cooked portions or storage reservation.</p>
      <ul>{shared.map((line) => <li key={`${line.canonicalIngredientId}:${line.variantId}`}>{line.name} · {line.total === null ? 'quantity needs review' : `${formatKitchenQuantity(line.total, line.unit, line.contributions.some(({ approximate }) => approximate))}`} for {new Set(line.contributions.map(({ batchId }) => batchId)).size} batches</li>)}</ul>
    </details> : null}
    {routes.map((route) => {
      const recipe = request.recipeSnapshot.find(({ identity }) => identity.revisionId === route.recipeRevisionId)
      const event = draft.cookEvents.find((item) => item.intendedAt === route.expectedReadyAt && item.recipeRevisionId === route.recipeRevisionId)
      const batch = draft.batches.find(({ batchId }) => batchId === event?.batchId)
      const meals = draft.meals.filter(({ routeId }) => routeId === route.routeId)
      const remainder = batch ? batch.plannedOutput.amount - draft.allocations.filter(({ source }) => source.kind === 'planned-batch' && source.batchId === batch.batchId).reduce((sum, { amount }) => sum + amount.amount, 0) : 0
      const measuredEggs = batch ? recipe?.requirements.flatMap((requirement) => {
        if (requirement.optional && !route.ingredientSelections.some((selection) => selection.requirementId === requirement.requirementId && selection.selection === 'primary')) return []
        const use = measuredEggUse(requirement, batch.multiplier)
        return use ? [{ ...use, id: requirement.requirementId }] : []
      }) ?? [] : []
      const stored = meals.filter(({ service }) => service === 'refrigerated-leftover' || service === 'frozen-leftover')
      const assessment = request.serviceAssessments.find((item) => item.recipeRevisionId === route.recipeRevisionId)
      const taskId = `${route.routeId}:${route.recipeRevisionId}:${route.cookingStartsAt}:${batch?.multiplier}:${meals.map(({ date, meal, requestedPortions, service }) => `${date}:${meal}:${requestedPortions}:${service}`).join('|')}`
      return <details key={route.routeId} open={route.pattern === 'dedicated-prep' && weekDay.format(new Date(route.cookingStartsAt!)) === 'Sunday' || undefined}>
        <summary>{time.format(new Date(route.cookingStartsAt!))} · {recipe?.identity.title} · {route.activeMinutes} min hands-on</summary>
        {checkbox(taskId, `Cook ${recipe?.identity.title ?? 'batch'}${batch ? ` · ${formatAmount(batch.multiplier)}× recipe · ${batch.plannedOutput.amount} ${batch.plannedOutput.kind.replaceAll('-', ' ')} output` : ''}`)}
        {route.expectedReadyAt ? <p>Plan to finish {time.format(new Date(route.expectedReadyAt))}.</p> : null}
        <ul>{meals.map((meal) => <li key={meal.mealRequirementId}>
          {meal.date} {meal.meal} · {meal.requestedPortions} portions · {meal.service === 'fresh' ? 'Serve fresh' : meal.service === 'frozen-leftover' ? 'Freeze for this meal; keep frozen in transit and at work until reheating directly from frozen' : 'Refrigerate promptly and use for this meal'}
          {meal.service !== 'fresh' && assessment?.assembly.value && assessment.assembly.value !== 'none' ? ' · Finish assembly at serving' : ''}
        </li>)}</ul>
        {measuredEggs.map(({ id, yolks, amount, eggsToCrack }) => <p key={id}>Crack {eggsToCrack} eggs. Beat {yolks ? 'the yolks' : 'the eggs'} together and measure out {Number((100 * amount / eggsToCrack).toFixed(1))}% of the mixture ({formatAmount(amount)} {yolks ? 'yolks' : 'eggs'}). The shopping list rounds up to {eggsToCrack} whole eggs.</p>)}
        {remainder > 1e-9 && <p>{Number(remainder.toFixed(2))} source servings left unallocated. {recipe?.suitability.storageModes.length ? "Follow the reviewed handling instructions if keeping them." : "Storage has not been reviewed for this recipe."}</p>}
        {stored.length ? <>
          <p>Portion into shallow containers promptly. Keep refrigerated at 40°F or colder, or freeze at 0°F for portions labeled frozen. Keep cold during transport. If reheating, check for 165°F throughout.</p>
          {recipe?.suitability.notes.map((note) => <p key={note}>{note}</p>)}
          <a href={stored.some(({ service }) => service === 'frozen-leftover') ? FROZEN_GUIDANCE : STORAGE_GUIDANCE} target="_blank" rel="noreferrer">USDA handling guidance ↗</a>
        </> : null}
      </details>
    })}
    {message ? <p role="status">{message}</p> : null}
  </section>
}
