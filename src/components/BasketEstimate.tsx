import { useMemo, useState } from 'react'
import { unitCodeSchema, type CanonicalIngredient, type UnitCode } from '../domain/catalog'
import { createBasketPricer, loadLocalPrices, saveLocalPrice } from '../domain/basketPricing'
import type { BatchGroceryDemand } from '../domain/planningGroceryV3'
import { convertQuantity, formatAmount } from '../domain/units'

export function BasketEstimate({ demand, ingredients, meals, portions }: { demand: BatchGroceryDemand; ingredients: CanonicalIngredient[]; meals: number; portions: number }) {
  const [prices, setPrices] = useState(() => loadLocalPrices(ingredients))
  const [selected, setSelected] = useState('')
  const [message, setMessage] = useState('')
  const key = (line: BatchGroceryDemand['lines'][number]) => `${line.canonicalIngredientId}:${line.variantId}`
  const basket = useMemo(() => createBasketPricer(ingredients, prices)(demand), [demand, ingredients, prices])
  const line = demand.lines.find((item) => key(item) === selected)
  const price = prices.find(({ ingredientId, variantId }) => `${ingredientId}:${variantId}` === selected)
  const money = (amount: number) => `$${amount.toFixed(2)}`
  return <section className="basket-estimate" aria-label="Estimated basket prices">
    <h2>Estimated grocery checkout</h2>
    <p>USD estimates for priced items. Edit them for your usual store. {basket.unpriced} lines have unknown prices or unresolved amounts.</p>
    <div className="coverage-grid">
      <div><span>Before pantry</span><strong>{money(basket.beforePantry)}</strong></div>
      <div><span>To buy after pantry</span><strong>{money(basket.checkout)}</strong></div>
      <div><span>Pantry savings</span><strong>{money(basket.beforePantry - basket.checkout)}</strong></div>
    </div>
    <p>{meals ? `${money(basket.checkout / meals)} per planned meal` : 'No planned meals'}{portions ? ` · ${money(basket.checkout / portions)} per portion` : ''} · {money(basket.perishableRemainderValue)} in perishable package remainder to use up.</p>
    {basket.unknownItems.length ? <details><summary>Unpriced and unresolved items</summary><ul>{basket.unknownItems.map((item, index) => <li key={index}>{item.name} · {item.variant} · {item.reason}</li>)}</ul></details> : null}
    {basket.leftovers.length ? <details><summary>Package leftovers</summary><ul>{basket.leftovers.map((item, index) => <li key={index}>{item.name} · {formatAmount(item.amount)} {item.unit} · {item.perishable ? 'Perishable, plan to use' : 'Reusable remainder'}</li>)}</ul></details> : null}
    {demand.lines.length ? <details><summary>Edit package prices</summary>
      <label>Ingredient and form <select value={selected} onChange={(event) => { setSelected(event.target.value); setMessage('') }}><option value="">Choose an ingredient</option>{demand.lines.map((item) => <option key={key(item)} value={key(item)}>{item.name} · {item.variant}</option>)}</select></label>
      {line ? <form key={selected} onSubmit={(event) => {
        event.preventDefault()
        try {
          const data = new FormData(event.currentTarget)
          const item = { ingredientId: line.canonicalIngredientId, variantId: line.variantId, amount: Number(data.get('amount')), unit: data.get('unit') as UnitCode, dollars: Number(data.get('price')), perishable: data.has('perishable') }
          const ingredient = ingredients.find(({ id }) => id === item.ingredientId)
          if (!ingredient) throw new Error('Ingredient catalog entry unavailable.')
          convertQuantity({ amount: item.amount, unit: item.unit }, ingredient.baseUnit, ingredient)
          saveLocalPrice(item); setPrices(loadLocalPrices(ingredients)); setMessage('Price saved for future baskets.')
        } catch (error) { setMessage(error instanceof Error ? error.message : 'Price could not be saved.') }
      }}>
        <label>Package amount<input name="amount" type="number" min="0.0001" step="any" defaultValue={price?.amount} required/></label>
        <label>Unit<select name="unit" defaultValue={price?.unit ?? line.unit}>{unitCodeSchema.options.map((unit) => <option key={unit}>{unit}</option>)}</select></label>
        <label>Package price (USD)<input name="price" type="number" min="0" step="0.01" defaultValue={price?.dollars} required/></label>
        <label><input name="perishable" type="checkbox" defaultChecked={price?.perishable}/> Perishable</label>
        <button type="submit">Save package estimate</button>
      </form> : null}
      {message ? <p role="status">{message}</p> : null}
    </details> : null}
  </section>
}
