import type { CanonicalIngredient } from '../domain/catalog'
import { createBasketPricer, loadLocalPrices } from '../domain/basketPricing'
import type { BatchGroceryDemand } from '../domain/planningGroceryV3'
import { formatAmount } from '../domain/units'

export function BasketEstimate({ demand, ingredients, meals, portions, onManagePrices }: {
  demand: BatchGroceryDemand
  ingredients: CanonicalIngredient[]
  meals: number
  portions: number
  onManagePrices?: () => void
}) {
  const basket = createBasketPricer(ingredients, loadLocalPrices(ingredients))(demand)
  const money = (amount: number) => `$${amount.toFixed(2)}`
  return <section className="basket-estimate" aria-label="Estimated basket prices">
    <h2>Estimated grocery checkout</h2>
    <p>USD subtotal for priced items. {basket.unpriced} lines have unknown prices or unresolved amounts.</p>
    {basket.priced ? <>
      <div className="coverage-grid">
        <div><span>Before pantry</span><strong>{money(basket.beforePantry)}</strong></div>
        <div><span>To buy after pantry</span><strong>{money(basket.checkout)}</strong></div>
        <div><span>Pantry savings</span><strong>{money(basket.beforePantry - basket.checkout)}</strong></div>
      </div>
      <p>From observed prices: {money(basket.checkoutBySource.observed)} · From sample estimates: {money(basket.checkoutBySource.sample)}{basket.checkoutBySource.imported ? ` · Other recorded prices: ${money(basket.checkoutBySource.imported)}` : ''}.</p>
      <p>Proportional cost after pantry {money(basket.proportionalCost)}. Checkout includes whole packages.</p>
      {!basket.unpriced && meals > 0 && portions > 0 && <p>{money(basket.checkout / meals)} per planned meal · {money(basket.checkout / portions)} per portion.</p>}
      <p>{money(basket.perishableRemainderValue)} of priced perishable package extras to use up.</p>
    </> : <p>{basket.unpriced ? 'No usable prices for this list yet.' : 'No items to price.'}</p>}
    {basket.unknownItems.length ? <details><summary>Unpriced and unresolved items</summary><ul>{basket.unknownItems.map((item, index) => <li key={index}>{item.name} · {item.variant} · {item.reason}</li>)}</ul></details> : null}
    {basket.leftovers.length ? <details><summary>Package leftovers</summary><ul>{basket.leftovers.map((item, index) => <li key={index}>{item.name} · {formatAmount(item.amount)} {item.unit} · {item.perishable ? 'Perishable, plan to use' : 'Reusable remainder'}</li>)}</ul></details> : null}
    {onManagePrices && <button type="button" onClick={onManagePrices}>Manage ingredient prices</button>}
  </section>
}
