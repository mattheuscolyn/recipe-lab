import type { CanonicalIngredient } from '../domain/catalog'
import { createBasketPricer, loadPackageOffers } from '../domain/basketPricing'
import type { BatchGroceryDemand } from '../domain/planningGroceryV3'
import { formatKitchenQuantity } from '../domain/units'

export function BasketEstimate({ basket, demand, ingredients, meals, portions, complete = true, onManagePrices }: {
  basket?: ReturnType<ReturnType<typeof createBasketPricer>>
  demand: BatchGroceryDemand
  ingredients: CanonicalIngredient[]
  meals: number
  portions: number
  complete?: boolean
  onManagePrices?: () => void
}) {
  basket ??= createBasketPricer(ingredients, loadPackageOffers(ingredients))(demand)
  const partial = Boolean(basket.unknownQuantities || basket.missingPrices || !complete)
  const money = (amount: number) => `$${amount.toFixed(2)}`
  return <section className="basket-estimate" aria-label="Estimated basket prices">
    <h2>{partial ? 'Known-price subtotal' : 'Estimated grocery checkout'}</h2>
    <p>{basket.missingPrices} missing prices · {basket.unknownQuantities} quantities to review.</p>
    {basket.priced ? <>
      <div className="coverage-grid">
        <div><span>Before pantry</span><strong>{money(basket.beforePantry)}</strong></div>
        <div><span>To buy after pantry</span><strong>{money(basket.checkout)}</strong></div>
        {basket.beforePantry > basket.checkout && ![...basket.selections.values()].some(({ chosen, recommended }) => chosen.id !== recommended.id)
          ? <div><span>Pantry savings</span><strong>{money(basket.beforePantry - basket.checkout)}</strong></div> : null}
      </div>
      <p>From observed prices: {money(basket.checkoutBySource.observed)} · From sample estimates: {money(basket.checkoutBySource.sample)}{basket.checkoutBySource.imported ? ` · Other recorded prices: ${money(basket.checkoutBySource.imported)}` : ''}.</p>
      {!partial && meals > 0 && portions > 0 && <p>{money(basket.checkout / meals)} per planned meal · {money(basket.checkout / portions)} per portion.</p>}
    </> : <p>{basket.unpriced ? 'No usable prices for this list yet.' : 'No items to price.'}</p>}
    {basket.unknownItems.length ? <details><summary>Unpriced and unresolved items</summary><ul>{basket.unknownItems.map((item, index) => <li key={index}>{item.name} · {item.variant} · {item.reason}</li>)}</ul></details> : null}
    {basket.leftovers.length ? <details><summary>Package leftovers</summary><ul>{basket.leftovers.map((item, index) => <li key={index}>{item.name} · {formatKitchenQuantity(item.amount, item.unit)} · {item.perishable ? 'Perishable, plan to use' : 'Reusable remainder'}</li>)}</ul></details> : null}
    {onManagePrices && <button type="button" onClick={onManagePrices}>Manage ingredient prices</button>}
  </section>
}
