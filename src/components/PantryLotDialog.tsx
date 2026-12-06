import { PantryOfferLinks } from './PantryOfferLinks'
import { IngredientEditor } from './IngredientEditor'
import { unitLabel } from '../domain/unitLabel'
import { BarcodeCamera } from './BarcodeCamera'
import { externalLookupEnabled, lookupProduct, normalizeBarcode, type PantryProduct } from '../domain/barcode'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { unitCodeSchema, type CanonicalIngredient, type UnitCode } from '../domain/catalog'
import { isSelectableIngredient } from '../domain/ingredientNames'
import { ingredientForVariant } from '../domain/units'
import { compatiblePantryUnits } from '../domain/pantry'
import type { PantryLot } from '../domain/personalData'

const emptyProducts: Record<string, PantryProduct> = {}
const focusableSelector = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function PantryLotDialog({ ingredients, lot, newLotId, returnFocus, onClose, onSave, onCreateIngredient, onSaveCatalogSize, scanning = false, bulk = false, products = emptyProducts }: { ingredients: CanonicalIngredient[]; lot: PantryLot | null; newLotId: string; returnFocus: HTMLElement | null; onClose: () => void; scanning?: boolean; bulk?: boolean; products?: Record<string, PantryProduct>; onSaveCatalogSize?: (barcode:string, expected:PantryProduct, size:NonNullable<PantryProduct['packageSize']>) => Promise<void>; onCreateIngredient: (value: CanonicalIngredient) => Promise<void>; onSave: (lot: PantryLot, product?: PantryProduct, continuous?: boolean) => void }) {
  const [code, setCode] = useState('')
  const [typed, setTyped] = useState('')
  const [continuous, setContinuous] = useState(bulk)
  const [packageAmount, setPackageAmount] = useState('')
  const [packageUnit, setPackageUnit] = useState<UnitCode | ''>('')
  const [savingSize,setSavingSize] = useState(false)
  const [creating, setCreating] = useState(false)
  const [savingIngredient, setSavingIngredient] = useState(false)
  const [ingredientError, setIngredientError] = useState('')
  const createTrigger = useRef<HTMLButtonElement>(null)
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [source, setSource] = useState<PantryProduct['source']>('manual')
  const [loading, setLoading] = useState(false)
  const edits = useRef({name: false, size: false})
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [])
  const initialIngredient = lot ? ingredients.find(({ id }) => id === lot.canonicalIngredientId) ?? null : null
  const [query, setQuery] = useState(initialIngredient?.displayName ?? '')
  const [ingredient, setIngredient] = useState<CanonicalIngredient | null>(initialIngredient)
  const [variantId, setVariantId] = useState(lot?.variantId ?? initialIngredient?.variants[0]?.id ?? '')
  const [quantity, setQuantity] = useState(lot ? String(lot.quantity) : '')
  const [unit, setUnit] = useState<UnitCode>(lot?.unit ?? initialIngredient?.baseUnit ?? 'item')
  const [bestBy, setBestBy] = useState(lot?.bestBy ?? '')
  const [note, setNote] = useState(lot?.note ?? '')
  const dialogRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const results = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    const choices = ingredients.filter(isSelectableIngredient)
    if (!normalized) return choices.slice(0, 10)
    return choices.filter((candidate) => [candidate.displayName, ...candidate.aliases].some((name) => name.toLowerCase().includes(normalized))).slice(0, 10)
  }, [ingredients, query])
  const units = ingredient ? compatiblePantryUnits(ingredientForVariant(ingredient, variantId)) : []

  useEffect(() => {
    const dialog = dialogRef.current
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (creating) {
          if (!savingIngredient) {
            setCreating(false)
            requestAnimationFrame(() => createTrigger.current?.focus())
          }
        } else onClose()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable.at(-1)!
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)

    }
  }, [onClose, creating, savingIngredient])

  useEffect(() => {
    closeRef.current?.focus()
    return () => { if (returnFocus?.isConnected) returnFocus.focus() }
  }, [returnFocus])

  const chooseIngredient = (next: CanonicalIngredient) => {
    setIngredient(next)
    setQuery(next.displayName)
    setVariantId(next.variants[0].id)
    setUnit(ingredientForVariant(next, next.variants[0].id).baseUnit)
  }
  const acceptCode = useCallback((value: string) => {
    const code = normalizeBarcode(value)
    if (!code) { setNotice('Enter a valid UPC or EAN, including its check digit.'); return }
    pending.current?.abort()
    pending.current = null
    setCode(code)
    const cached = products[code]
    if (cached) {
      setName(cached.name)
      setSource(cached.source)
      const size = cached.packageSize
      if (size) {
        setPackageAmount(String(size.amount))
        setPackageUnit(size.unit)
      }
      const match = ingredients.find(item => item.id === cached.ingredientId && item.variants.some(v => v.id === cached.variantId))
      if (match) {
        setIngredient(match)
        setQuery(match.displayName)
        setVariantId(cached.variantId)
        const variant = ingredientForVariant(match, cached.variantId)
        if (size && compatiblePantryUnits(variant).includes(size.unit)) {
          setUnit(size.unit)
        } else setUnit(variant.baseUnit)
      }
      setNotice('Found in your product catalog.')
      return
    }
    if (!externalLookupEnabled()) {
      setNotice('External lookup is off. Enter the product name and choose a pantry ingredient.')
      return
    }
    const controller = new AbortController()
    pending.current = controller
    const timer = setTimeout(() => controller.abort(), 6500)
    setLoading(true)
    setNotice('Looking up product…')
    void lookupProduct(code, controller.signal).then(value => {
      if (pending.current !== controller) return
      if (!edits.current.name && value) setName(value.name)
      if (!edits.current.size && value?.packageSize) {
        setPackageAmount(String(value.packageSize.amount))
        setPackageUnit(value.packageSize.unit)
      }
      setSource(value ? 'open-food-facts' : 'manual')
      setNotice(value ? 'Product suggestion. Check the name and full package size against your label.' : 'Unknown product. Enter its name and choose an ingredient.')
    }).catch(error => {
      if (pending.current === controller) setNotice(error instanceof Error && error.message === 'Lookup limit reached.'
        ? 'Lookup limit reached. Try again later or enter product details manually.' : 'Lookup unavailable. Enter product details manually.')
    }).finally(() => { clearTimeout(timer); if (pending.current === controller) setLoading(false) })
  }, [ingredients, products])
  async function createIngredient(value: CanonicalIngredient) {
    setSavingIngredient(true)
    setIngredientError('')
    try {
      await onCreateIngredient(value)
      chooseIngredient(value)
      setCreating(false)
      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLSelectElement>('[aria-label="Pantry variant"]')?.focus())
    } catch (error) {
      setIngredientError((error instanceof Error ? error.message : 'Could not save the ingredient.') + ' Check the account sync status before retrying.')
    } finally { setSavingIngredient(false) }
  }
  const sizeAmount = Number(packageAmount)
  const validSize = Number.isFinite(sizeAmount) && sizeAmount > 0 && packageUnit !== ''
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const amount = Number(quantity)
    if (!ingredient || !variantId || !Number.isFinite(amount) || amount <= 0 || !units.includes(unit)) return
    if (scanning && (!code || loading || !name.trim())) return
    if (scanning && packageAmount && !validSize) return
    onSave({ ...lot, ...(scanning ? { barcode: code } : {}), id: lot?.id ?? newLotId, canonicalIngredientId: ingredient.id, variantId, quantity: amount, unit, bestBy: bestBy || null, note: note.trim() }, scanning ? { name: name.trim(), ingredientId: ingredient.id, variantId, source, ...(validSize && packageUnit ? { packageSize: { amount: sizeAmount, unit: packageUnit } } : products[code]?.packageSize ? { packageSize: null } : {}) } : undefined, scanning && continuous)
  }

  return <div className="detail-backdrop pantry-backdrop" role="presentation" onMouseDown={onClose}><section ref={dialogRef} className="pantry-dialog" role="dialog" aria-modal="true" aria-labelledby="pantry-dialog-title" onMouseDown={(event) => event.stopPropagation()}>
    <button ref={closeRef} className="close-button" type="button" onClick={onClose} aria-label="Close pantry item editor">×</button>
    <p className="eyebrow">Pantry inventory</p><h2 id="pantry-dialog-title">{lot ? 'Edit pantry lot' : 'Add pantry item'}</h2><p>Record only what you know. Separate packages or best-by dates can stay as separate lots.</p>
    {scanning && !code ? <form onSubmit={event => { event.preventDefault(); acceptCode(typed) }}>
      <BarcodeCamera onCode={acceptCode}/>
      <label>Barcode<input inputMode="numeric" value={typed} onChange={event => setTyped(event.target.value)} required/></label>
      <button type="submit">Look up barcode</button><p>{externalLookupEnabled() ? 'Unknown barcodes are sent to Open Food Facts for product lookup.' : 'Search your product catalog. Enter new products manually while external lookup is off.'}</p>
    </form> : null}
    {scanning && <p role="status">{notice}</p>}
    {creating && <section aria-label="Create pantry ingredient">
      <h3>Create pantry ingredient</h3>
      <IngredientEditor initialName={query} initialUnit={packageUnit || undefined} busy={savingIngredient}
        onSave={value => void createIngredient(value)}
        onCancel={() => { setCreating(false); requestAnimationFrame(() => createTrigger.current?.focus()) }}/>
      {ingredientError && <p role="alert">{ingredientError}</p>}
    </section>}
    {(!scanning || code) && <form hidden={creating} onSubmit={submit}>
      {scanning && <><p>Barcode {code}</p><label>Product name<input required maxLength={200} value={name} onChange={event => { edits.current.name = true; setName(event.target.value) }}/></label>
        <fieldset className="pantry-package"><legend>Full package (optional)</legend>
          <label>Labeled package amount<input type="number" min="0" step="any" inputMode="decimal" value={packageAmount} onChange={event => { edits.current.size = true; setPackageAmount(event.target.value) }}/></label>
          <label>Package unit<select required={Boolean(packageAmount)} value={packageUnit} onChange={event => { edits.current.size = true; setPackageUnit(event.target.value as UnitCode | '') }}><option value="">Choose unit</option>{unitCodeSchema.options.map(value => <option key={value} value={value}>{unitLabel(value)}</option>)}</select></label>
          {onSaveCatalogSize && products[code] && products[code].ingredientId === ingredient?.id &&
            products[code].variantId === variantId && name === products[code].name && validSize && packageUnit &&
            (products[code].packageSize?.amount !== sizeAmount || products[code].packageSize?.unit !== packageUnit) &&
            <button type="button" disabled={savingSize} onClick={async () => {
              setSavingSize(true)
              try {
                await onSaveCatalogSize(code,products[code],{amount:sizeAmount,unit:packageUnit})
                setNotice('Labeled size updated. You can close without adding stock. Review saved prices below.')
              } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not update labeled size.') }
              finally { setSavingSize(false) }
            }}>Save labeled size only</button>}
        </fieldset>
        {source === 'open-food-facts' && <p>Product data from <a href={'https://world.openfoodfacts.org/product/' + code}>Open Food Facts</a> (ODbL).</p>}
        <label><input type="checkbox" checked={continuous} onChange={event => setContinuous(event.target.checked)}/> Scan another after saving</label></>}
      {(() => {
        const barcode = code || lot?.barcode
        const saved = barcode && products[barcode]
        if (!barcode || !saved || !saved.packageSize || saved.ingredientId !== ingredient?.id || saved.variantId !== variantId) return null
        if (scanning && (name !== saved.name || saved.packageSize.amount !== sizeAmount || saved.packageSize.unit !== packageUnit)) return null
        return <PantryOfferLinks key={JSON.stringify([barcode,saved.ingredientId,saved.variantId,saved.packageSize])} barcode={barcode} product={saved}/>
      })()}
      <label className="pantry-search"><span>Ingredient</span><input aria-label="Search pantry ingredients" value={query} onChange={(event) => { setQuery(event.target.value); if (event.target.value !== ingredient?.displayName) setIngredient(null) }} placeholder="Search the ingredient catalog…" autoComplete="off"/></label>
      {!ingredient ? <div className="ingredient-results" aria-label="Matching ingredients">{results.map((candidate) => <button type="button" key={candidate.id} onClick={() => chooseIngredient(candidate)}><strong>{candidate.displayName}</strong><small>{candidate.variants.map(({ label }) => label).join(' · ')}</small></button>)}{!results.length ? <p>No catalog ingredients match that search.</p> : null}</div> : <button className="chosen-ingredient" type="button" onClick={() => setIngredient(null)}><span><strong>{ingredient.displayName}</strong><small>Change ingredient</small></span>✓</button>}
      {!ingredient && <button type="button" ref={createTrigger} onClick={() => { setIngredientError(''); setCreating(true) }}>Create pantry ingredient</button>}
      {ingredient ? <div className="pantry-fields">
        <label>Form / variant<select aria-label="Pantry variant" value={variantId} onChange={(event) => { setVariantId(event.target.value); setUnit(ingredientForVariant(ingredient, event.target.value).baseUnit) }}>{ingredient.variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.label}</option>)}</select></label>
        {scanning && validSize && packageUnit && units.includes(packageUnit) && <button type="button" onClick={() => { setQuantity(packageAmount); setUnit(packageUnit) }}>Use full package</button>}
        <label>Remaining quantity<input aria-label="Pantry quantity" type="number" min="0.001" step="any" required value={quantity} onChange={(event) => setQuantity(event.target.value)}/></label>
        <label>Unit<select aria-label="Pantry unit" value={unit} onChange={(event) => setUnit(event.target.value as UnitCode)}>{units.map((candidate) => <option key={candidate} value={candidate}>{unitLabel(candidate)}</option>)}</select></label>
        <label>Best by <span>(optional)</span><input aria-label="Best-by date" type="date" value={bestBy} onChange={(event) => setBestBy(event.target.value)}/></label>
        <label className="pantry-note">Note <span>(optional)</span><textarea aria-label="Pantry note" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Package, location, or reminder…"/></label>
      </div> : null}
      <p className="pantry-safety-note">Best-by dates are planning cues, not food-safety verdicts. Pantry amounts are not automatically consumed.</p>
      <div className="dialog-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" type="submit" disabled={!ingredient || !(Number(quantity) > 0) || (scanning && (loading || !name.trim()))}>{lot ? 'Save changes' : 'Add to pantry'}</button></div>
    </form>}
  </section></div>
}
