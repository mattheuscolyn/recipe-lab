import { useState, type FormEvent } from 'react'
import { libraryIngredients } from '../data/ingredientCatalog'
import { unitCodeSchema, type CanonicalIngredient } from '../domain/catalog'
import { unitLabel } from '../domain/unitLabel'

const newVariant = () => ({ id: `variant-private-${crypto.randomUUID()}`, label: 'Standard', form: 'standard' })


export function IngredientEditor({ ingredient, onSave, onRemove, onCancel, initialName, initialUnit, busy }: {
  initialName?: string
  initialUnit?: CanonicalIngredient['baseUnit']
  busy?: boolean
  ingredient?: CanonicalIngredient
  onSave: (value: CanonicalIngredient) => void
  onRemove?: () => void
  onCancel: () => void
}) {
  const [id] = useState(() => ingredient?.id ?? `ingredient-private-${crypto.randomUUID()}`)
  const [variants, setVariants] = useState(() => ingredient?.variants ?? [newVariant()])
  const [confirmRemove, setConfirmRemove] = useState(false)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    onSave({
      id,
      displayName: String(data.get('name')),
      aliases: String(data.get('aliases')).split(',').map((alias) => alias.trim()).filter(Boolean),
      baseUnit: unitCodeSchema.parse(data.get('baseUnit')),
      variants,
    })
  }
  return <form className="ingredient-editor-grid" onSubmit={submit}>
    {ingredient && libraryIngredients.some(({ id }) => id === ingredient.id) && <p className="field-hint ingredient-editor-wide">Changes to this catalog entry apply only to your kitchen.</p>}
    <label>Ingredient name<input name="name" autoFocus defaultValue={ingredient?.displayName ?? initialName} required maxLength={100}/></label>
    <label>Aliases (comma separated)<input name="aliases" defaultValue={ingredient?.aliases.join(', ')} maxLength={700}/></label>
    <label>Recipe unit<select name="baseUnit" defaultValue={ingredient?.baseUnit ?? initialUnit ?? 'item'}>{unitCodeSchema.options.map((unit) => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}</select></label>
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
      <button disabled={busy} type="submit" className="primary">Save ingredient</button>
      <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      {onRemove && (confirmRemove ? <>
        <button type="button" className="danger" onClick={onRemove}>Confirm removal</button>
        <button type="button" onClick={() => setConfirmRemove(false)}>Keep ingredient</button>
      </> : <button type="button" className="danger" onClick={() => setConfirmRemove(true)}>Remove ingredient</button>)}
    </div>
  </form>
}
