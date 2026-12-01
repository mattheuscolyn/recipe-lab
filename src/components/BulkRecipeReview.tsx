import { appStorage } from '../cloud/storage'
import { useState } from 'react'
import { libraryRecipes, libraryIngredients } from '../data/recipeLibrary'
import { unitCodeSchema, type RecipeV2, type UnitCode } from '../domain/catalog'
import { enableReviewedImports, importedRecipeToPersonalInput, ingredientNeedsPlanningReview, personalIngredientCatalog, type PersonalRecipeLibrary } from '../domain/personalRecipesV3'
import { convertQuantity } from '../domain/units'

type Correction = { amount: string; unit?: UnitCode; ingredientId?: string; variantId?: string; ingredientQuery?: string }

export function BulkRecipeReview({ library, onSaved }: { library: PersonalRecipeLibrary; onSaved: (library: PersonalRecipeLibrary) => void }) {
  const [query, setQuery] = useState('')
  const [showIncomplete, setShowIncomplete] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [corrections, setCorrections] = useState<Record<string, Correction>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState('')
  const ingredients = personalIngredientCatalog(library, libraryIngredients)
  const ingredientMap = new Map(ingredients.map((item) => [item.id, item]))
  const enabled = new Set(library.recipes.map(({ personalRecipeId }) => personalRecipeId))
  const available = libraryRecipes.filter(({ id }) => !enabled.has(id))
  const incomplete = (recipe: RecipeV2) => recipe.requirements.some(ingredientNeedsPlanningReview)
  const matches = available.filter((recipe) => incomplete(recipe) === showIncomplete && `${recipe.title} ${recipe.category} ${recipe.tags.join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()))
  const save = () => {
    try {
      const now = new Date().toISOString()
      const inputs = available.filter(({ id }) => selected.includes(id)).map((recipe) => {
        const input = importedRecipeToPersonalInput(recipe, now)
        recipe.requirements.forEach((line, index) => {
          if (!ingredientNeedsPlanningReview(line)) return
          const correction = corrections[line.id]
          const amount = Number(correction?.amount)
          if (!correction || !Number.isFinite(amount) || amount <= 0) throw new Error(`Enter the amount for ${recipe.title}: ${line.originalText}`)
          const base = input.ingredients[index]
          const ingredientId = correction.ingredientId ?? base.ingredientId
          const variantId = correction.variantId ?? base.variantId
          const ingredient = ingredientMap.get(ingredientId)!
          const unit = correction.unit ?? line.quantity?.unit ?? ingredient.baseUnit
          convertQuantity({ amount, unit }, ingredient.baseUnit, ingredient)
          input.ingredients[index] = { ...base, amount, unit, ingredientId, variantId }
        })
        return input
      })
      onSaved(enableReviewedImports(appStorage(), library, inputs, ingredients))
      setMessage(`Enabled ${inputs.length} recipes for fresh meals.`)
      setSelected([]); setConfirmed(false)
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not enable these recipes.') }
  }
  return <details className="bulk-review">
    <summary>Enable recipes in bulk</summary>
    <p>Select recipes whose listed servings, ingredients and timing work for you. Recipes with missing amounts or choices can be corrected below. Fresh planning uses the published total time as a conservative hands-on limit.</p>
    <div className="section-jumps">
      <button type="button" aria-pressed={!showIncomplete} onClick={() => setShowIncomplete(false)}>Complete planning amounts ({available.filter((item) => !incomplete(item)).length})</button>
      <button type="button" aria-pressed={showIncomplete} onClick={() => setShowIncomplete(true)}>Needs ingredient review ({available.filter(incomplete).length})</button>
    </div>
    <label>Filter bulk recipes <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name or meal type"/></label>
    {!showIncomplete && matches.length ? <button type="button" onClick={() => setSelected((ids) => [...new Set([...ids, ...matches.map(({ id }) => id)])])}>Select all matching complete recipes</button> : null}
    <div className="bulk-review-list">{matches.map((recipe) => <article key={recipe.id}>
      <label><input type="checkbox" checked={selected.includes(recipe.id)} onChange={(event) => setSelected((ids) => event.target.checked ? [...ids, recipe.id] : ids.filter((id) => id !== recipe.id))}/> {recipe.title}</label>
      <small>{recipe.category} · {recipe.yield.source.label} · {recipe.times.totalMinutes} min · <a href={recipe.source.url} target="_blank" rel="noreferrer">{recipe.source.publisher} ↗</a></small>
      {selected.includes(recipe.id) ? recipe.requirements.filter(ingredientNeedsPlanningReview).map((line) => {
        const current = corrections[line.id] ?? { amount: '' }
        const patch = (value: Partial<Correction>) => setCorrections((all) => ({ ...all, [line.id]: { ...current, ...value } }))
        const ingredientIds = [line.canonicalIngredientId, ...line.alternatives.map((item) => item.canonicalIngredientId)]
        if (current.ingredientId) ingredientIds.push(current.ingredientId)
        if (current.ingredientQuery?.trim()) {
          ingredientIds.push(...ingredients.filter((item) => item.displayName.toLowerCase().includes(current.ingredientQuery!.trim().toLowerCase())).slice(0, 12).map(({ id }) => id))
        }
        const variants = ingredientIds.flatMap((ingredientId) => (ingredientMap.get(ingredientId)?.variants ?? []).map((variant) => ({ ...variant, ingredientId })))
        const unique = [...new Map(variants.map((variant) => [variant.id, variant])).values()]
        return <fieldset key={line.id}><legend>{line.originalText}</legend>
          <label>Amount <input type="number" min="0.0001" step="any" value={current.amount} onChange={(event) => patch({ amount: event.target.value })}/></label>
          <label>Find another ingredient <input value={current.ingredientQuery ?? ''} onChange={(event) => patch({ ingredientQuery: event.target.value })} placeholder="Optional"/></label>
          <label>Variant <select value={current.variantId ?? line.variantId} onChange={(event) => {
            const variant = unique.find(({ id }) => id === event.target.value)!
            patch({ variantId: variant.id, ingredientId: variant.ingredientId, unit: ingredientMap.get(variant.ingredientId)?.baseUnit })
          }}>{unique.map((variant) => <option key={variant.id} value={variant.id}>{ingredientMap.get(variant.ingredientId)?.displayName} · {variant.label}</option>)}</select></label>
          <label>Unit <select value={current.unit ?? line.quantity?.unit ?? ingredientMap.get(line.canonicalIngredientId)?.baseUnit} onChange={(event) => patch({ unit: event.target.value as UnitCode })}>{unitCodeSchema.options.map((unit) => <option key={unit}>{unit}</option>)}</select></label>
        </fieldset>
      }) : null}
    </article>)}</div>
    <label><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)}/> I reviewed the selected recipes for my household’s fresh meals.</label>
    <button type="button" className="primary" disabled={!confirmed || !selected.length} onClick={save}>Enable {selected.length} selected</button>
    {message ? <p role="status">{message}</p> : null}
  </details>
}
