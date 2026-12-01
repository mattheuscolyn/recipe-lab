import { useState, useRef } from 'react'
import './App.css'
import { appStorage } from './cloud/storage'
import { PersonalRecipeForm } from './components/PersonalRecipeForm'
import { PantryLotDialog } from './components/PantryLotDialog'
import { PreparedRemainders } from './components/WeeklyCooking'
import { HouseholdTransfer } from './components/HouseholdTransfer'
import { AcceptedWeekGrocery } from './components/AcceptedWeekPlan'
import { V3PlannerPreview } from './components/V3PlannerPreview'
import { emptyWeeklyOperations, loadWeeklyOperations, updateWeeklyOperations, type UpdateWeeklyOperations } from './domain/weeklyOperations'
import { emptyPersonalRecipeLibrary, inspectPersonalRecipeLibrary, personalIngredientCatalog } from './domain/personalRecipesV3'
import { loadAcceptedWeekPlan, savedWeekFor } from './domain/weekDraftAcceptanceV3'
import { libraryIngredients } from './data/ingredientCatalog'
import { shiftWeek, startOfWeek } from './domain/mealPlan'
import { pantryDateState, type PantryDateState } from './domain/pantry'
import { emptyPersonalData, loadPersonalData, type PantryLot } from './domain/personalData'
import { loadPersonalDataV3, personalDataV3Schema } from './domain/personalDataV3'
import { formatAmount } from './domain/units'

const sections = [['library', 'My Recipes'], ['plan', 'Plan'], ['pantry', 'Pantry'], ['grocery', 'Grocery']] as const
type Section = typeof sections[number][0]
const todayIso = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const friendlyDate = (iso: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', options).format(new Date(`${iso}T12:00:00`))

function CuratedLibrary() {
  const [loaded] = useState(() => inspectPersonalRecipeLibrary(appStorage()))
  const [library, setLibrary] = useState(() => loaded.library ?? emptyPersonalRecipeLibrary())
  return <PersonalRecipeForm library={library} onSaved={setLibrary} recoveryError={loaded.error} recoveryRaw={loaded.rawRecovery}/>
}

export default function App() {
  const [section, setSection] = useState<Section>('library')
  const [classic] = useState(() => loadPersonalData(appStorage()).data)
  const [savedData] = useState(() => loadPersonalDataV3(appStorage(), classic))
  const current = savedData.data ?? personalDataV3Schema.parse({
    ...emptyPersonalData(), schemaVersion: 3, preferences: classic.preferences,
    mealRequirements: [], cookEvents: [], batches: [], allocations: [], preparedFoodLots: [], tasks: [],
    legacyRecipeChoices: [], migrationRecovery: null,
  })
  const [stock, setStock] = useState(() => {
    try { return { operations: loadWeeklyOperations(appStorage()), error: null } }
    catch { return { operations: emptyWeeklyOperations(), error: 'The shopping and cooking log is unreadable. Download an account backup before making changes.' } }
  })
  const { operations } = stock
  const originalPantry = savedData.data?.pantry ?? classic.pantry
  const pantry = operations.pantry ?? originalPantry
  const updateOperations: UpdateWeeklyOperations = (update) => {
    setStock({ operations: updateWeeklyOperations(appStorage(), update), error: null })
  }
  const [weekStart, setWeekStart] = useState(() => loadAcceptedWeekPlan(appStorage()).envelope?.current.request.horizon.start ?? startOfWeek(todayIso()))
  const generatedPlanForWeek = section === 'grocery' ? savedWeekFor(loadAcceptedWeekPlan(appStorage()).envelope, weekStart) : null
  const personalLibrary = section === 'pantry' ? inspectPersonalRecipeLibrary(appStorage()).library : null
  const pantryIngredients = personalLibrary ? personalIngredientCatalog(personalLibrary, libraryIngredients) : libraryIngredients
  const ingredientMap = new Map(pantryIngredients.map((ingredient) => [ingredient.id, ingredient]))
  const [backupMessage, setBackupMessage] = useState<string | null>(null)
  const [pantryDialog, setPantryDialog] = useState<{ lot: PantryLot | null; newLotId: string; returnFocus: HTMLElement } | null>(null)
  const pantryAddButtonRef = useRef<HTMLButtonElement>(null)
  const [pantryQuery, setPantryQuery] = useState('')
  const [pantryFilter, setPantryFilter] = useState<'all' | 'soon' | 'none'>('all')
  const [deletePantryId, setDeletePantryId] = useState<string | null>(null)

  const savePantryLot = (lot: PantryLot) => {
    try {
      updateOperations((state) => {
        const lots = state.pantry ?? originalPantry
        return { ...state, pantry: lots.some(({ id }) => id === lot.id) ? lots.map((item) => item.id === lot.id ? lot : item) : [...lots, lot] }
      })
      setBackupMessage(null)
    } catch (error) { setBackupMessage(error instanceof Error ? error.message : 'Could not save pantry stock.'); return }
    setPantryDialog(null)
    window.requestAnimationFrame(() => pantryAddButtonRef.current?.focus())
  }
  const openNewPantryLot = (returnFocus: HTMLElement) => {
    setPantryDialog({ lot: null, newLotId: `pantry-lot-${crypto.randomUUID()}`, returnFocus })
  }
  const removePantryLot = (id: string) => {
    try {
      updateOperations((state) => ({ ...state, pantry: (state.pantry ?? originalPantry).filter((lot) => lot.id !== id) }))
      setBackupMessage(null)
    } catch (error) { setBackupMessage(error instanceof Error ? error.message : 'Could not update pantry stock.'); return }
    setDeletePantryId(null)
    window.requestAnimationFrame(() => pantryAddButtonRef.current?.focus())
  }
  const pantryLots = (() => {
    const stateOrder: Record<PantryDateState, number> = { expired: 0, soon: 1, later: 2, none: 3 }
    return pantry.filter((lot) => {
      const ingredient = ingredientMap.get(lot.canonicalIngredientId)
      const variant = ingredient?.variants.find(({ id }) => id === lot.variantId)
      const text = `${ingredient?.displayName ?? ''} ${variant?.label ?? ''} ${lot.note}`.toLowerCase()
      const dateState = pantryDateState(lot.bestBy, todayIso())
      const matchesFilter = pantryFilter === 'all' || (pantryFilter === 'soon' && (dateState === 'expired' || dateState === 'soon')) || (pantryFilter === 'none' && dateState === 'none')
      return matchesFilter && text.includes(pantryQuery.trim().toLowerCase())
    }).sort((left, right) => stateOrder[pantryDateState(left.bestBy, todayIso())] - stateOrder[pantryDateState(right.bestBy, todayIso())] || (left.bestBy ?? '9999').localeCompare(right.bestBy ?? '9999'))
  })()


  return <div className="app-shell">
    <header className="app-header">
      <button type="button" className="brand" onClick={() => setSection('library')}><span>R</span><b>Recipe Lab</b><small>Private kitchen</small></button>
      <nav aria-label="Primary">{sections.map(([id, label]) => <button type="button" key={id} aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>{label}</button>)}</nav>
    </header>
    {stock.error || savedData.error ? <div className="storage-banner" role="status">{stock.error ?? savedData.error}</div> : null}
    {section === 'library' ? <main className="content-page">
      <section className="page-heading"><div><p className="eyebrow">Your private kitchen</p><h1>My Recipes</h1><p>Keep the dishes you want to cook again.</p></div><div className="backup-card"><HouseholdTransfer/></div></section>
      <CuratedLibrary/>
    </main> : null}
    {section === 'plan' ? <V3PlannerPreview current={current} pantryLots={pantry} operations={operations} onOperations={updateOperations} weekStart={weekStart} onWeekChange={setWeekStart} onGrocery={() => setSection('grocery')}/> : null}
    {section === 'pantry' ? <main className="content-page pantry-page"><section className="page-heading compact"><div><p className="eyebrow">Pantry</p><h1>Use what you have.</h1><p>Track exact lots and optional best-by dates. Planning estimates availability but never consumes inventory.</p><div className="section-jumps"><button type="button" onClick={() => setSection('plan')}>← Weekly Plan</button><button type="button" onClick={() => setSection('grocery')}>View Grocery →</button></div></div><div className="pantry-summary"><strong>{pantry.length}</strong><span>recorded lot{pantry.length === 1 ? '' : 's'}</span><button ref={pantryAddButtonRef} type="button" className="primary" onClick={(event) => openNewPantryLot(event.currentTarget)}>＋ Add pantry item</button></div></section><section className="pantry-disclosure"><strong>Planning estimate only</strong><span>Estimates use dated stock before its best-by date. Confirming a purchase adds stock. Confirming batch preparation deducts known amounts.</span></section><section className="browse-tools pantry-tools"><label><span className="sr-only">Search pantry</span><input value={pantryQuery} onChange={(event) => setPantryQuery(event.target.value)} placeholder="Search pantry items or notes…"/></label><div className="filter-row" aria-label="Pantry filters">{([['all','All'],['soon','Use soon'],['none','No date']] as const).map(([value,label]) => <button type="button" key={value} className={pantryFilter === value ? 'active' : ''} aria-pressed={pantryFilter === value} onClick={() => setPantryFilter(value)}>{label}</button>)}</div><p>{pantryLots.length} shown</p></section>{pantry.length === 0 ? <section className="empty-state pantry-empty"><span>🫙</span><h2>Your pantry starts empty</h2><p>Add only inventory you actually have. Recipe Lab will never fabricate pantry quantities.</p><button type="button" onClick={(event) => openNewPantryLot(event.currentTarget)}>Add first pantry item</button></section> : pantryLots.length === 0 ? <section className="empty-state"><span>⌕</span><h2>No pantry lots match</h2><button type="button" onClick={() => { setPantryQuery(''); setPantryFilter('all') }}>Clear filters</button></section> : <section className="pantry-grid">{pantryLots.map((lot) => { const ingredient = ingredientMap.get(lot.canonicalIngredientId); const variant = ingredient?.variants.find(({ id }) => id === lot.variantId); const dateState = pantryDateState(lot.bestBy, todayIso()); return <article className={`pantry-card ${dateState}`} key={lot.id}><header><div><p>{variant?.label ?? lot.variantId}</p><h2>{ingredient?.displayName ?? lot.canonicalIngredientId}</h2></div><span className="date-status">{dateState === 'expired' ? 'Past best-by' : dateState === 'soon' ? 'Use soon' : dateState === 'later' ? 'Dated' : 'No date'}</span></header><strong className="pantry-quantity">{formatAmount(lot.quantity)} <small>{lot.unit}</small></strong>{lot.bestBy ? <p className="best-by">Best by {friendlyDate(lot.bestBy,{month:'long',day:'numeric',year:'numeric'})}</p> : <p className="best-by">No best-by date recorded</p>}{lot.note ? <p className="pantry-note-text">{lot.note}</p> : null}<footer><button type="button" onClick={(event) => setPantryDialog({ lot, newLotId: lot.id, returnFocus: event.currentTarget })}>Edit</button>{deletePantryId === lot.id ? <><span>Delete this lot?</span><button type="button" className="danger" onClick={() => removePantryLot(lot.id)}>Confirm delete</button><button type="button" onClick={() => setDeletePantryId(null)}>Cancel</button></> : <button type="button" onClick={() => setDeletePantryId(lot.id)}>Delete</button>}</footer>{dateState === 'expired' ? <small className="safety-copy">A passed best-by date does not by itself determine safety or disposal.</small> : null}</article>})}</section>}{backupMessage ? <p role="status">{backupMessage}</p> : null}<PreparedRemainders operations={operations} onUpdate={updateOperations}/></main> : null}
    {section === 'grocery' && generatedPlanForWeek ? <main className="content-page grocery-page">
      <section className="page-heading compact">
        <div><p className="eyebrow">Saved generated week</p><h1>One weekly grocery list.</h1>
        <p>Cooking batches are counted once. Confirmed cooking and purchases update what is left to buy. Checkmarks stay with this kitchen.</p>
        <div className="section-jumps"><button type="button" onClick={() => setSection('plan')}>← Weekly Plan</button><button type="button" onClick={() => setSection('pantry')}>Manage Pantry</button></div></div>
        <WeekNavigation weekStart={weekStart} onChange={setWeekStart}/>
      </section>
      <AcceptedWeekGrocery envelope={generatedPlanForWeek} operations={operations} pantry={pantry} onUpdate={updateOperations}/>
    </main> : null}
    {section === 'grocery' && !generatedPlanForWeek ? <main className="content-page grocery-page"><section className="page-heading compact">
      <div><h1>Grocery list</h1><p>Save a week from Plan to build a shopping list that accounts for your pantry.</p><button type="button" onClick={() => setSection('plan')}>Open Plan</button></div>
      <WeekNavigation weekStart={weekStart} onChange={setWeekStart}/>
    </section></main> : null}
    <footer className="app-footer"><span>Recipe Lab · Private account</span></footer>
    {pantryDialog ? <PantryLotDialog ingredients={pantryIngredients} lot={pantryDialog.lot} newLotId={pantryDialog.newLotId} returnFocus={pantryDialog.returnFocus} onClose={() => setPantryDialog(null)} onSave={savePantryLot}/> : null}
  </div>
}

function WeekNavigation({ weekStart, onChange }: { weekStart: string; onChange: (week: string) => void }) {
  return <div className="week-navigation" aria-label="Week navigation"><button type="button" aria-label="Previous week" onClick={() => onChange(shiftWeek(weekStart,-1))}>←</button><div><span>Week of</span><strong>{friendlyDate(weekStart,{month:'long',day:'numeric',year:'numeric'})}</strong></div><button type="button" onClick={() => onChange(startOfWeek(todayIso()))}>Today</button><button type="button" aria-label="Next week" onClick={() => onChange(shiftWeek(weekStart,1))}>→</button></div>
}
