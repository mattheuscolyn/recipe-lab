import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { appStorage } from '../cloud/storage'
import { libraryIngredients } from '../data/ingredientCatalog'
import { LOCAL_PRICES_KEY, preferredPrice, priceUnitSchema, priceUsableQuantity, readPriceBook, savePriceOption, type LocalPrice, type PriceOption } from '../domain/basketPricing'
import { unitCodeSchema, type CanonicalIngredient } from '../domain/catalog'
import { isSelectableIngredient } from '../domain/ingredientNames'
import type { PantryLot } from '../domain/personalData'
import { ingredientSearchText, removeIngredientDefinition, saveIngredientDefinition } from '../domain/ingredientManagement'
import { activePersonalRecipes, emptyPersonalRecipeLibrary, inspectPersonalRecipeLibrary, personalIngredientCatalog } from '../domain/personalRecipesV3'
import { formatAmount, ingredientForVariant } from '../domain/units'

const unitNames: Partial<Record<LocalPrice['unit'], string>> = { oz_mass: 'oz (weight)', fl_oz: 'fl oz', item: 'each' }
const unitLabel = (unit: LocalPrice['unit']) => unitNames[unit] ?? unit
const money = (amount: number, precision = 2) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: precision }).format(amount)
const yieldLabels = { measured: 'Measured', 'label-reported': 'From the label', estimated: 'Estimated yield' }
const sourceLabels = { sample: 'Sample estimate', observed: 'Observed price', imported: 'Imported price' }
const pageSize = 24
type Variant = CanonicalIngredient['variants'][number]
type Editor = { type: 'ingredient'; ingredient?: CanonicalIngredient } | { type: 'price'; ingredient: CanonicalIngredient; variant: Variant; price?: PriceOption }
const newVariant = () => ({ id: `variant-private-${crypto.randomUUID()}`, label: 'Standard', form: 'standard' })
const messageFor = (error: unknown) => error instanceof Error ? error.message : 'This change could not be saved.'

function IngredientEditor({ ingredient, onSave, onRemove, onCancel }: {
  ingredient?: CanonicalIngredient
  onSave: (value: CanonicalIngredient) => void
  onRemove?: () => void
  onCancel: () => void
}) {
  const [variants, setVariants] = useState(() => ingredient?.variants ?? [newVariant()])
  const [confirmRemove, setConfirmRemove] = useState(false)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    onSave({
      id: ingredient?.id ?? `ingredient-private-${crypto.randomUUID()}`,
      displayName: String(data.get('name')),
      aliases: String(data.get('aliases')).split(',').map((alias) => alias.trim()).filter(Boolean),
      baseUnit: unitCodeSchema.parse(data.get('baseUnit')),
      variants,
    })
  }
  return <form className="ingredient-editor-grid" onSubmit={submit}>
    {ingredient && libraryIngredients.some(({ id }) => id === ingredient.id) && <p className="field-hint ingredient-editor-wide">Changes to this catalog entry apply only to your kitchen.</p>}
    <label>Ingredient name<input name="name" defaultValue={ingredient?.displayName} required maxLength={100}/></label>
    <label>Aliases (comma separated)<input name="aliases" defaultValue={ingredient?.aliases.join(', ')} maxLength={700}/></label>
    <label>Recipe unit<select name="baseUnit" defaultValue={ingredient?.baseUnit ?? 'item'}>{unitCodeSchema.options.map((unit) => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}</select></label>
    <fieldset className="ingredient-editor-wide">
      <legend>Forms and variants</legend>
      {variants.map((variant, index) => <div className="ingredient-variant-fields" key={variant.id}>
        <label>Variant {index + 1} name<input value={variant.label} required maxLength={100} onChange={(event) => setVariants(variants.map((row) => row.id === variant.id ? { ...row, label: event.target.value } : row))}/></label>
        <label>Form<input aria-label={`Variant ${index + 1} form`} value={variant.form} required maxLength={80} onChange={(event) => setVariants(variants.map((row) => row.id === variant.id ? { ...row, form: event.target.value } : row))}/></label>
        <button type="button" disabled={variants.length === 1} onClick={() => setVariants(variants.filter(({ id }) => id !== variant.id))} aria-label={`Remove variant ${index + 1}`}>Remove</button>
      </div>)}
      <button type="button" onClick={() => setVariants([...variants, newVariant()])}>Add variant</button>
    </fieldset>
    <div className="ingredient-editor-wide ingredient-actions">
      <button type="submit" className="primary">Save ingredient</button>
      <button type="button" onClick={onCancel}>Cancel</button>
      {onRemove && (confirmRemove ? <>
        <button type="button" className="danger" onClick={onRemove}>Confirm removal</button>
        <button type="button" onClick={() => setConfirmRemove(false)}>Keep ingredient</button>
      </> : <button type="button" className="danger" onClick={() => setConfirmRemove(true)}>Remove ingredient</button>)}
    </div>
  </form>
}

function PriceEditor({ ingredient, variant, price, onSave, onCancel }: {
  ingredient: CanonicalIngredient
  variant: Variant
  price?: PriceOption
  onSave: (value: LocalPrice) => void
  onCancel: () => void
}) {
  const baseUnit = ingredientForVariant(ingredient, variant.id).baseUnit
  const [withYield, setWithYield] = useState(Boolean(price?.usableYield))
  const [unit, setUnit] = useState<LocalPrice['unit']>(price?.unit ?? baseUnit)
  const direct = priceUsableQuantity({ ingredientId: ingredient.id, variantId: variant.id, amount: 1, dollars: 0, unit, perishable: false }, ingredient)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = (key: string) => String(data.get(key) ?? '').trim() || undefined
    onSave({
      id: price?.id, ingredientId: ingredient.id, variantId: variant.id,
      amount: Number(data.get('amount')), unit, dollars: Number(data.get('dollars')),
      product: value('product'), retailer: value('retailer'), observedDate: value('date'), productUrl: value('url'),
      promotion: value('promotion'), perishable: data.has('perishable'), preferred: data.has('preferred'), source: value('date') || !price ? 'observed' : price.source,
      available: !data.has('unavailable'),
      usableYield: withYield ? {
        amount: Number(data.get('yieldAmount')),
        unit: unitCodeSchema.parse(data.get('yieldUnit')),
        basis: data.get('basis') as NonNullable<LocalPrice['usableYield']>['basis'],
        explanation: String(data.get('explanation')),
      } : undefined,
    })
  }
  return <form className="ingredient-editor-grid" onSubmit={submit}>
    <p className="ingredient-editor-wide">{ingredient.displayName} · {variant.label}</p>
    <label>Product or brand<input name="product" defaultValue={price?.product} maxLength={300}/></label>
    <label>Store<input name="retailer" defaultValue={price?.retailer} maxLength={300}/></label>
    <label>Package quantity<input name="amount" type="number" step="any" min="0.000001" defaultValue={price?.amount} required/></label>
    <label>Package unit<select name="unit" value={unit} onChange={(event) => setUnit(priceUnitSchema.parse(event.target.value))}>{priceUnitSchema.options.map((option) => <option key={option} value={option}>{unitLabel(option)}</option>)}</select></label>
    <label>Regular package price (USD)<input name="dollars" type="number" step="0.01" min="0" defaultValue={price?.dollars} required/></label>
    <label>Observed date<input name="date" type="date" defaultValue={price?.observedDate}/></label>
    <label>Product URL (optional)<input name="url" type="url" defaultValue={price?.productUrl}/></label>
    <label>Promotion terms (optional)<input name="promotion" defaultValue={price?.promotion} maxLength={300} placeholder="Example: coupon required"/></label>
    <p className="field-hint ingredient-editor-wide">Planning uses the regular package price. Promotion terms are saved for reference.</p>
    <label><input type="checkbox" checked={withYield} onChange={(event) => setWithYield(event.target.checked)}/> Enter usable quantity per package</label>
    <label><input name="preferred" type="checkbox" defaultChecked={price?.preferred}/> Prefer this option when tied</label>
    <label><input name="unavailable" type="checkbox" defaultChecked={price?.available === false}/> Unavailable for purchase</label>
    {withYield ? <fieldset className="ingredient-editor-wide ingredient-editor-grid">
      <legend>Usable quantity from one purchased package</legend>
      <label>Usable amount<input name="yieldAmount" type="number" step="any" min="0.000001" required defaultValue={price?.usableYield?.amount}/></label>
      <label>Usable unit<select name="yieldUnit" defaultValue={price?.usableYield?.unit ?? baseUnit}>{unitCodeSchema.options.map((option) => <option key={option} value={option}>{unitLabel(option)}</option>)}</select></label>
      <label>Yield basis<select name="basis" defaultValue={price?.usableYield?.basis ?? 'measured'}><option value="measured">Measured</option><option value="label-reported">From the label</option><option value="estimated">Estimated</option></select></label>
      <label>Yield source or explanation<input name="explanation" required maxLength={500} defaultValue={price?.usableYield?.explanation} placeholder="Example: 5 usable stalks per bunch"/></label>
    </fieldset> : !direct && <p className="ingredient-warning ingredient-editor-wide" role="status">You can save this price now. Planning needs a usable yield in {unitLabel(baseUnit)} before it can use the price.</p>}
    <label className="ingredient-editor-wide"><input name="perishable" type="checkbox" defaultChecked={price?.perishable}/> Perishable</label>
    <div className="ingredient-editor-wide ingredient-actions"><button type="submit" className="primary">Save price</button><button type="button" onClick={onCancel}>Cancel</button></div>
  </form>
}

function PriceDetails({ price, ingredient, preferred, onEdit }: {
  price: PriceOption; ingredient: CanonicalIngredient; preferred: boolean; onEdit: () => void
}) {
  const usable = priceUsableQuantity(price, ingredient)
  return <div className="ingredient-price">
    <div className="ingredient-price-top"><strong>{price.product || 'Package price'}</strong><strong>{money(price.dollars)}</strong></div>
    <div className="ingredient-price-tags">
      <span>{sourceLabels[price.source]}</span>
      {price.available === false ? <span>Unavailable</span> : preferred && price.preferred ? <span>Preferred when tied</span> : null}
    </div>
    <dl>
      <div><dt>Package</dt><dd>{formatAmount(price.amount)} {unitLabel(price.unit)}</dd></div>
      <div><dt>Unit price</dt><dd>{usable ? `${money(price.dollars / usable.amount, 5)} / ${unitLabel(usable.unit)}` : 'Yield needs review'}</dd></div>
      {price.retailer && <div><dt>Store</dt><dd>{price.retailer}</dd></div>}
      {price.observedDate && <div><dt>Observed</dt><dd><time dateTime={price.observedDate}>{price.observedDate}</time></dd></div>}
      {price.usableYield && <div className="ingredient-editor-wide"><dt>Usable per package</dt><dd>{formatAmount(price.usableYield.amount)} {unitLabel(price.usableYield.unit)} · {yieldLabels[price.usableYield.basis]}. {price.usableYield.explanation}</dd></div>}
    </dl>
    {!usable && <p className="ingredient-warning">The planner needs a usable yield in {unitLabel(ingredientForVariant(ingredient, price.variantId).baseUnit)}.</p>}
    {price.promotion && <p className="field-hint">Promotion for reference · {price.promotion}</p>}
    <div className="ingredient-actions">
      {price.source !== 'sample' && <button type="button" onClick={onEdit}>Edit price</button>}
      {price.productUrl && <a className="inline-action" href={price.productUrl} target="_blank" rel="noreferrer">Product page</a>}
    </div>
  </div>
}

export function IngredientsPage({ pantry = [] }: { pantry?: PantryLot[] }) {
  const storage = appStorage()
  const [library, setLibrary] = useState(() => inspectPersonalRecipeLibrary(storage))
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'priced' | 'unpriced'>('all')
  const [onlyUsed, setOnlyUsed] = useState(false)
  const [browseAll, setBrowseAll] = useState(false)
  const [limit, setLimit] = useState(pageSize)
  const [referenceLimit, setReferenceLimit] = useState(pageSize)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const trigger = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)
  const catalog = useMemo(() => personalIngredientCatalog(library.library ?? emptyPersonalRecipeLibrary(), libraryIngredients), [library])
  const recipes = useMemo(() => activePersonalRecipes(library.library ?? emptyPersonalRecipeLibrary()), [library])
  const usedIds = useMemo(() => new Set(recipes.flatMap((recipe) => recipe.requirements.flatMap((line) => [line.canonicalIngredientId, ...line.alternatives.map((choice) => choice.canonicalIngredientId)]))), [recipes])
  // Price changes and ingredient edits both affect matching and unit conversions.
  const rawPrices = storage.getItem(LOCAL_PRICES_KEY)
  const priceResult = useMemo(() => {
    try { return { ...readPriceBook(catalog, { getItem: () => rawPrices }), failed: false } }
    catch { return { options: [], references: [], failed: true } }
  }, [catalog, rawPrices])
  const optionsByIngredient = useMemo(() => {
    const grouped = new Map<string, PriceOption[]>()
    for (const option of priceResult.options) {
      const group = grouped.get(option.ingredientId)
      if (group) group.push(option)
      else grouped.set(option.ingredientId, [option])
    }
    return grouped
  }, [priceResult.options])
  const reviewLines = recipes.flatMap((recipe) => recipe.requirements.filter((line) => {
    const ingredient = catalog.find(({ id }) => id === line.canonicalIngredientId)
    return !ingredient || !isSelectableIngredient(ingredient) || line.confidence === 'needs-review' || (!line.optional && !line.selectedPlanningQuantity && line.nonQuantified !== 'to-taste')
      || /including at least one hot|measured by dry pint/i.test(line.originalText + ' ' + (ingredient?.variants.find(({ id }) => id === line.variantId)?.label ?? ''))
  }).map((line) => ({ title: recipe.identity.title, key: line.requirementId, source: line.originalText, note: line.reviewNote })))
  const filtered = useMemo(() => {
    const terms = ingredientSearchText(query).split(' ').filter(Boolean)
    return catalog.filter((ingredient) => {
      const options = optionsByIngredient.get(ingredient.id) ?? []
      if (!isSelectableIngredient(ingredient)) return false
      if (!browseAll && !usedIds.has(ingredient.id) && !pantry.some((lot) => lot.canonicalIngredientId === ingredient.id) && !options.some(({ source }) => source !== 'sample')) return false
      const search = ingredientSearchText([ingredient.displayName, ...ingredient.aliases, ...ingredient.variants.flatMap(({ label, form }) => [label, form]), ...options.flatMap(({ product, retailer }) => [product, retailer])].join(' '))
      return terms.every((term) => search.includes(term)) && (!onlyUsed || usedIds.has(ingredient.id))
        && (filter === 'all' || (filter === 'priced' ? options.length > 0 : options.length === 0))
    }).sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id))
  }, [browseAll, catalog, filter, onlyUsed, optionsByIngredient, pantry, query, usedIds])
  const changeSearch = (next: string) => { setQuery(next); setLimit(pageSize) }
  useEffect(() => { if (editor) heading.current?.focus() }, [editor])
  useEffect(() => { if (error) errorRef.current?.focus() }, [error])
  function open(event: React.MouseEvent<HTMLButtonElement>, next: Editor) {
    trigger.current = event.currentTarget
    setEditor(next)
    setError('')
    setMessage('')
  }
  function close() {
    setEditor(null)
    setError('')
    requestAnimationFrame(() => (trigger.current?.isConnected ? trigger.current : add.current)?.focus())
  }
  function apply(action: () => void, success: string) {
    try { action(); close(); setMessage(success) } catch (failure) { setError(messageFor(failure)) }
  }
  return <main className="content-page ingredients-page">
    <div className="page-heading">
      <div><h1>Ingredients</h1><p>Manage the ingredients and package prices used in your kitchen.</p></div>
      <button type="button" className="primary" ref={add} disabled={Boolean(library.error)} onClick={(event) => open(event, { type: 'ingredient' })}>Add ingredient</button>
    </div>
    {library.error && <p className="ingredient-warning" role="alert">{library.error}</p>}
    {priceResult.failed && <p className="ingredient-warning" role="alert">Saved prices could not be read. Download an account backup before making changes.</p>}
    {message && <p role="status" className="ingredient-message">{message}</p>}
    {editor && <section className="ingredient-editor" aria-labelledby="ingredient-editor-title" onKeyDown={(event) => { if (event.key === 'Escape') close() }}>
      <h2 id="ingredient-editor-title" tabIndex={-1} ref={heading}>{editor.type === 'ingredient' ? editor.ingredient ? 'Edit ingredient' : 'Add ingredient' : editor.price ? 'Edit price' : 'Add price'}</h2>
      {editor.type === 'ingredient' ? <IngredientEditor key={editor.ingredient?.id ?? 'new'} ingredient={editor.ingredient} onCancel={close} onSave={(value) => apply(() => {
        saveIngredientDefinition(storage, libraryIngredients, value)
        setLibrary(inspectPersonalRecipeLibrary(storage))
        changeSearch(value.displayName)
        setOnlyUsed(false)
        setBrowseAll(true)
        setFilter('all')
      }, 'Ingredient saved.')} onRemove={editor.ingredient && !libraryIngredients.some(({ id }) => id === editor.ingredient?.id) ? () => apply(() => {
        removeIngredientDefinition(storage, libraryIngredients, editor.ingredient!.id)
        setLibrary(inspectPersonalRecipeLibrary(storage))
      }, 'Ingredient removed.') : undefined}/> :
      <PriceEditor key={editor.price?.id ?? editor.variant.id} {...editor} onCancel={close} onSave={(value) => apply(() => {
        savePriceOption(value, storage)
      }, priceUsableQuantity(value, editor.ingredient) ? 'Price saved.' : 'Price saved. Planning still needs a usable yield.')}/>}
      {error && <p className="ingredient-warning" role="alert" tabIndex={-1} ref={errorRef}>{error}</p>}
    </section>}
    <section className="ingredient-tools" aria-label="Filter ingredients">
      <label>Search ingredients<input type="search" value={query} onChange={(event) => changeSearch(event.target.value)} placeholder="Name, alias, form, or product"/></label>
      <label>Price filter<select value={filter} onChange={(event) => { setFilter(event.target.value as typeof filter); setLimit(pageSize) }}><option value="all">All ingredients</option><option value="priced">Priced</option><option value="unpriced">Unpriced</option></select></label>
      <label><input type="checkbox" checked={onlyUsed} onChange={(event) => { setOnlyUsed(event.target.checked); setLimit(pageSize) }}/> Used in My Recipes</label>
    </section>
    <label className="ingredient-browse-control"><input type="checkbox" checked={browseAll} onChange={(event) => { setBrowseAll(event.target.checked); setLimit(pageSize) }}/> Browse all normalized ingredients</label>
    {reviewLines.length > 0 && <details className="ingredient-references">
      <summary>Ingredient review ({reviewLines.length})</summary>
      <ul>{reviewLines.map((line) => <li key={line.key}><strong>{line.title}</strong><p>{line.source}</p><p>{line.note ?? 'Choose an ingredient or confirm the quantity in My Recipes.'}</p></li>)}</ul>
    </details>}
    <p className="field-hint" role="status">{filtered.length} {filtered.length === 1 ? 'ingredient' : 'ingredients'} found</p>
    {priceResult.references.length > 0 && <details className="ingredient-references">
      <summary>Reference observations ({priceResult.references.length})</summary>
      <p>Imported observations are for review. Only prices saved to an ingredient form affect planning.</p>
      <ul>
        {priceResult.references.slice(0, referenceLimit).map((item) => <li key={item.id}>
          <strong>{item.product || 'Unmatched price record'}</strong>
          <p>{item.dollars != null ? money(item.dollars) : 'Price unknown'} · {item.amount != null && item.unit ? `${formatAmount(item.amount)} ${item.unit}` : 'Package size unknown'}{item.retailer ? ` · ${item.retailer}` : ''}{item.observedAt ? ` · ${item.observedAt.slice(0, 10)}` : ''}</p>
          {item.note && <p>{item.note}</p>}
          <details><summary>Original observation</summary><pre>{JSON.stringify(item.raw, null, 2)}</pre></details>
        </li>)}
      </ul>
      {referenceLimit < priceResult.references.length && <button type="button" onClick={() => setReferenceLimit(referenceLimit + pageSize)}>Show more observations</button>}
    </details>}
    <div className="ingredient-list">
      {filtered.slice(0, limit).map((ingredient) => {
        const options = optionsByIngredient.get(ingredient.id) ?? []
        return <article className="ingredient-card" key={ingredient.id}>
          <div className="ingredient-card-top">
            <div><h2>{ingredient.displayName}</h2>
              <p className="field-hint">Recipe unit · {unitLabel(ingredient.baseUnit)}{usedIds.has(ingredient.id) ? ' · In My Recipes' : ''}</p>
              {ingredient.aliases.length > 0 && <p className="field-hint">Also called {ingredient.aliases.join(', ')}</p>}
            </div>
            <button type="button" disabled={Boolean(library.error)} onClick={(event) => open(event, { type: 'ingredient', ingredient })}>Edit ingredient</button>
          </div>
          {ingredient.variants.map((variant) => {
            const choices = options.filter(({ variantId }) => variantId === variant.id)
            const preferred = preferredPrice(choices, ingredient, variant.id)
            const orderedChoices = preferred ? [preferred, ...choices.filter(({ id }) => id !== preferred.id)] : choices
            return <details className="ingredient-variant" key={variant.id}><summary><span>{variant.label}</span><span>{preferred ? `${money(preferred.dollars)} / package${preferred.source === 'sample' ? ' · estimate' : ''}${priceUsableQuantity(preferred, ingredient) ? '' : ' · yield needed'}` : 'No price'}</span></summary>
              <div className="ingredient-price-list">
                {orderedChoices.map((price) => <PriceDetails key={price.id} price={price} ingredient={ingredient} preferred={preferred?.id === price.id} onEdit={() => {
                  trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
                  setError(''); setMessage(''); setEditor({ type: 'price', ingredient, variant, price })
                }}/>)}
                {!choices.length && <p className="field-hint">No price recorded for this form.</p>}
                <button type="button" disabled={priceResult.failed} onClick={(event) => open(event, { type: 'price', ingredient, variant })}>Add price</button>
              </div>
            </details>
          })}
        </article>
      })}
    </div>
    {filtered.length === 0 && <p>No ingredients match these filters.</p>}
    {limit < filtered.length && <button type="button" onClick={() => setLimit(limit + pageSize)}>Show more ingredients</button>}

  </main>
}
