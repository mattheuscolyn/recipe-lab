import type { ShoppingOption } from '../domain/packageSelection'
import { formatAmount } from '../domain/units'
import { groceryQuantity } from '../domain/groceryDisplay'

type Selection = { chosen: ShoppingOption; recommended: ShoppingOption; alternatives: ShoppingOption[]; uses: number }
const money = (dollars: number) => `$${dollars.toFixed(2)}`
const size = (amount: number, unit: string) => `${formatAmount(amount)} ${unit === 'oz_mass' ? 'oz' : unit === 'fl_oz' ? 'fl oz' : unit === 'item' ? 'count' : unit}`

function describe(option: ShoppingOption) {
  return option.parts.map(({ offer, packages }) => `${packages} × ${offer.product || 'package'} (${size(offer.amount, offer.unit)})`).join(' + ')
}

export function PackagePurchaseChoice({ name, selection, onChoose }: {
  name: string
  selection: Selection
  onChoose?: (selection: string) => void
}) {
  const { chosen, recommended, alternatives, uses } = selection
  return <div className="grocery-packages">
    <p><strong>{chosen.id === recommended.id ? 'Recommended' : 'Selected'}</strong> {describe(chosen)} · {money(chosen.checkout)}
      {chosen.parts.some(({ offer }) => offer.source === 'sample') ? ' sample estimate' : ''}</p>
    <ul>{chosen.parts.map(({ offer, packages, usablePerPackage, usableUnit }, index) => <li key={offer.id ?? index}>
      {packages > 1 ? `${money(offer.dollars)} each · ` : ''}
      {groceryQuantity(offer.ingredientId, usablePerPackage, usableUnit, offer.usableYield?.basis === 'estimated')} usable per package
      {offer.retailer ? ` · ${offer.retailer}` : ''}{offer.observedDate ? ` · ${offer.observedDate}` : ''}
      {offer.productUrl ? <> · <a href={offer.productUrl} target="_blank" rel="noreferrer">Product</a></> : null}
      {offer.promotion ? <small> · {offer.promotion}</small> : null}
    </li>)}</ul>
    {alternatives.length && onChoose ? <label>Package options
      <select aria-label={`Package options for ${name}`} value={chosen.id === recommended.id ? '' : chosen.id} onChange={(event) => onChoose(event.target.value)}>
        <option value="">Recommended · {describe(recommended)} · {money(recommended.checkout)}</option>
        {alternatives.map((option) => {
          const difference = option.checkout - recommended.checkout
          const more = option.usable - recommended.usable
          const quantity = groceryQuantity(option.parts[0].offer.ingredientId, Math.abs(more), option.parts[0].usableUnit)
          return <option key={option.id} value={option.id}>
            {describe(option)} · {money(option.checkout)}{Math.abs(difference) > .005 ? ` · ${money(Math.abs(difference))} ${difference > 0 ? 'more upfront' : 'less upfront'}` : ''}
            {Math.abs(more) > 1e-8 ? ` · ${quantity} ${more > 0 ? 'more' : 'less'}` : ''}
            {more > 0 && uses >= 3 && option.parts.every(({ offer }) => !offer.perishable) ? ` · used in ${uses} recipes` : ''}
            {more > 0 && option.parts.some(({ offer }) => offer.perishable) ? ' · extra is perishable' : ''}
          </option>
        })}
      </select>
    </label> : null}
  </div>
}
