import { RecipeNotes } from './components/RecipeNotes'
import { PersonalRecipeForm } from './components/PersonalRecipeForm'
import { appStorage, usingCloudStorage } from './cloud/storage'
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import './App.css'
import { PreparedRemainders } from './components/WeeklyCooking'
import { HouseholdTransfer } from './components/HouseholdTransfer'
import { emptyWeeklyOperations, loadWeeklyOperations, updateWeeklyOperations, WEEKLY_OPERATIONS_KEY, type UpdateWeeklyOperations } from './domain/weeklyOperations'
import { emptyPersonalRecipeLibrary, inspectPersonalRecipeLibrary, personalIngredientCatalog } from './domain/personalRecipesV3'
import { DiscoveryDeck } from './components/DiscoveryDeck'
import { PantryLotDialog } from './components/PantryLotDialog'
import { AcceptedWeekGrocery } from './components/AcceptedWeekPlan'
import { loadAcceptedWeekPlan, savedWeekFor } from './domain/weekDraftAcceptanceV3'
import { RecipePickerDialog, ScheduleRecipeDialog, type MealName } from './components/PlannerDialogs'
import { V3MigrationBlocked, V3PlannerPreview } from './components/V3PlannerPreview'
import { packageOffers } from './data/pilotCatalog'
import { libraryIngredients as canonicalIngredients, libraryRecipes as pilotRecipes } from './data/recipeLibrary'
import type { RecipeV2 } from './domain/catalog'
import { buildGroceryList } from './domain/grocery'
import { removeMealSlot, shiftWeek, startOfWeek, toggleMealLock, upsertMealSlot, weekDates } from './domain/mealPlan'
import { pantryDateState, type PantryDateState } from './domain/pantry'
import { emptyPreference, exportPersonalData, importPersonalData, type MealSlot, type PantryLot, type PreferenceStatus, type RecipePreference } from './domain/personalData'
import { commitPersonalDataV3, loadPersonalDataV3, loadPersonalDataV3MigrationSource, previewPersonalDataV3Migration } from './domain/personalDataV3'
import { formatAmount } from './domain/units'
import { usePersonalData } from './hooks/usePersonalData'

type Section = 'discover' | 'library' | 'plan' | 'pantry' | 'grocery'
type HistoryEntry = { recipeId: string; previous: RecipePreference | undefined; index: number; wasDeferred: boolean; reviewQueue: string[] | null }
const MEALS = ['Breakfast', 'Lunch', 'Dinner'] as const
const ingredientNames = new Map(canonicalIngredients.map((ingredient) => [ingredient.id, ingredient.displayName]))
const recipeMap = new Map(pilotRecipes.map((recipe) => [recipe.id, recipe]))
const knownRecipeIds = new Set(recipeMap.keys())
const knownIngredientVariants = new Map(canonicalIngredients.map((ingredient) => [ingredient.id, new Set(ingredient.variants.map(({ id }) => id))]))
const formatMinutes = (minutes: number) => minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ''}`
const todayIso = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const friendlyDate = (iso: string, options: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) => new Intl.DateTimeFormat('en-US', options).format(new Date(`${iso}T12:00:00`))
const preferenceLabel = (status: PreferenceStatus | null) => status === 'interested' ? 'Interested' : status === 'saved' ? 'Saved for later' : status === 'passed' ? 'Passed' : 'Unreviewed'
const tryAppStorage = (): Storage | null => { try { return appStorage() } catch { return null } }

function readOperationalStock() {
  try { return { operations: loadWeeklyOperations(tryAppStorage()), error: null } }
  catch { return { operations: emptyWeeklyOperations(), error: 'The shopping and cooking log is unreadable. Export household data before making changes.' } }
}

function PreferenceButtons({ preference, onStatus }: { preference: RecipePreference; onStatus: (status: PreferenceStatus) => void }) {
  return <div className="preference-actions" aria-label="Recipe preference">
    <button type="button" className={preference.status === 'interested' ? 'active' : ''} aria-pressed={preference.status === 'interested'} onClick={() => onStatus('interested')}>Interested</button>
    <button type="button" className={preference.status === 'saved' ? 'active' : ''} aria-pressed={preference.status === 'saved'} onClick={() => onStatus('saved')}>Save for later</button>
    <button type="button" className={preference.status === 'passed' ? 'active muted' : 'muted'} aria-pressed={preference.status === 'passed'} onClick={() => onStatus('passed')}>Pass</button>
  </div>
}

function RecipeDetail({ recipe, preference, onPreference, onSchedule, onClose, returnFocus }: { recipe: RecipeV2; preference: RecipePreference; onPreference: (next: RecipePreference) => void; onSchedule: () => void; onClose: () => void; returnFocus: HTMLElement | null }) {
  const dialogRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const dialog = dialogRef.current
    const focusableSelector = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
      if (event.key !== 'Tab' || !dialog) return
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
      if (!focusable.length) { event.preventDefault(); dialog.focus(); return }
      const first = focusable[0]
      const last = focusable.at(-1)!
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    const containFocus = (event: FocusEvent) => { if (dialog && !dialog.contains(event.target as Node)) closeRef.current?.focus() }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('focusin', containFocus)
    closeRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('focusin', containFocus)
      if (returnFocus?.isConnected) returnFocus.focus()
    }
  }, [onClose, returnFocus])

  return <div className="detail-backdrop" role="presentation" onMouseDown={onClose}><section ref={dialogRef} tabIndex={-1} className="recipe-detail" role="dialog" aria-modal="true" aria-labelledby="recipe-title" onMouseDown={(event) => event.stopPropagation()}>
    <button ref={closeRef} className="close-button" type="button" onClick={onClose} aria-label="Close recipe">×</button>
    <div className="detail-heading"><span className="detail-emoji" aria-hidden="true">{recipe.emoji}</span><div><p className="eyebrow">{recipe.category} · {formatMinutes(recipe.times.totalMinutes)}</p><h2 id="recipe-title">{recipe.title}</h2><p>{recipe.description}</p><button className="schedule-inline" type="button" onClick={onSchedule}>＋ Add to weekly plan</button></div></div>
    <div className="personal-panel"><div><p className="eyebrow">Your recipe</p><PreferenceButtons preference={preference} onStatus={(status) => onPreference({ ...preference, status })} /></div><label>Personal rating<select aria-label="Personal rating" value={preference.personalRating ?? ''} onChange={(event) => onPreference({ ...preference, personalRating: event.target.value ? Number(event.target.value) : null })}><option value="">Not rated</option>{[1,2,3,4,5].map((rating) => <option key={rating} value={rating}>{rating} / 5</option>)}</select></label><label className="check-label"><input type="checkbox" checked={preference.cooked} onChange={(event) => onPreference({ ...preference, cooked: event.target.checked })}/> Cooked</label><label className="notes-label">Personal notes<textarea value={preference.note} onChange={(event) => onPreference({ ...preference, note: event.target.value })} placeholder="What would you change next time?"/></label></div>
    <RecipeNotes key={recipe.id} recipeId={recipe.id}/>
    <p className="planning-note"><strong>Source yield:</strong> {recipe.yield.source.label}. <strong>Planning default:</strong> {recipe.yield.planningServings.default} people{recipe.yield.planningServings.assumption ? ` — ${recipe.yield.planningServings.assumption}` : ''}</p>
    <div className="detail-grid"><div><h3>Source ingredient facts</h3><ul className="ingredients">{recipe.requirements.map((line) => <li key={line.id}><strong>{line.originalText}</strong><small>{ingredientNames.get(line.canonicalIngredientId)} · {line.confidence}{line.optional ? ' · optional' : ''}{line.quantity?.approximate ? ' · approximate' : ''}</small></li>)}</ul></div><div><h3>Independent method summary</h3><ol className="steps">{recipe.methodSummary.map((step, index) => <li key={index}>{step}</li>)}</ol></div></div>
    <aside className="source-note">{recipe.source.reuse ? "Source-linked ingredient facts, normalized by Recipe Lab. " : "Source reviewed, not kitchen-tested. "} <a href={recipe.source.url} target="_blank" rel="noreferrer">Open the original at {recipe.source.publisher}</a>. Checked {recipe.source.checkedAt}. {recipe.source.author ? `Credit: ${recipe.source.author}. ` : ''}{recipe.source.reportedTiming ? `Source timing: ${recipe.source.reportedTiming}. ` : ''}{recipe.source.rating !== null && recipe.source.reviewCount !== null ? `Publisher rating: ${recipe.source.rating}/5 (${recipe.source.reviewCount} ratings). ` : ''} {recipe.source.reuse ? <>Office lunch and storage suitability are unreviewed. <a href={recipe.source.reuse.snapshotUrl}>Source version</a> · <a href={recipe.source.reuse.policy === 'cc-by-sa-4.0' ? recipe.source.reuse.licenseUrl : recipe.source.reuse.termsUrl}>{recipe.source.reuse.policy === 'cc-by-sa-4.0' ? 'CC BY-SA 4.0' : 'Canada.ca reuse terms'}</a></> : null}</aside>
    {recipe.source.nutritionPerServing ? <details className="source-note"><summary>Source-reported nutrition per serving</summary><ul>{recipe.source.nutritionPerServing.map(({ name, amount, unit }) => <li key={name}>{name} · {amount} {unit}</li>)}</ul></details> : null}
  </section></div>
}

function BrowseCard({ recipe, preference, onStatus, onOpen, onSchedule }: { recipe: RecipeV2; preference: RecipePreference; onStatus: (status: PreferenceStatus) => void; onOpen: (opener: HTMLButtonElement) => void; onSchedule: (opener: HTMLButtonElement) => void }) {
  return <article className="browse-card">
    <div className="card-topline"><span className="recipe-emoji" aria-hidden="true">{recipe.emoji}</span><span className={`status-pill ${preference.status ?? ''}`}>{preferenceLabel(preference.status)}</span></div>
    <p className="card-kicker">{recipe.category} · {formatMinutes(recipe.times.totalMinutes)}</p><h3>{recipe.title}</h3><p>{recipe.description}</p>
    <div className="tags">{recipe.tags.slice(0,3).map((tag) => <span key={tag}>{tag}</span>)}</div>
    <PreferenceButtons preference={preference} onStatus={onStatus}/><div className="browse-card-links"><button className="text-button" type="button" onClick={(event) => onOpen(event.currentTarget)}>Recipe details and source →</button><button className="text-button plan-link" type="button" onClick={(event) => onSchedule(event.currentTarget)}>＋ Add to plan</button></div>
  </article>
}

function CuratedLibrary() {
  const [loaded] = useState(() => inspectPersonalRecipeLibrary(tryAppStorage()))
  const [library, setLibrary] = useState(() => loaded.library ?? emptyPersonalRecipeLibrary())
  return <PersonalRecipeForm library={library} onSaved={setLibrary} recoveryError={loaded.error} recoveryRaw={loaded.rawRecovery}/>
}

function App() {
  const { data: classicData, setData, replaceData, storageError, recoveryBackup, loaded, persistent } = usePersonalData(knownRecipeIds, undefined, knownIngredientVariants)
  const [stock, setStock] = useState(readOperationalStock)
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (!usingCloudStorage() && (event.key === WEEKLY_OPERATIONS_KEY || event.key === null)) setStock(readOperationalStock())
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])
  const { operations } = stock
  const pantry = operations.pantry ?? classicData.pantry
  const data = useMemo(() => ({ ...classicData, pantry }), [classicData, pantry])
  const updateOperations: UpdateWeeklyOperations = (update) => {
    const storage = tryAppStorage()
    if (!storage) throw new Error('Browser storage is unavailable.')
    setStock({ operations: updateWeeklyOperations(storage, update), error: null })
  }
  const [showV3Preview, setShowV3Preview] = useState(true)
  const [v3StorageRevision, setV3StorageRevision] = useState(0)
  const [section, setSection] = useState<Section>('discover')
  const [detail, setDetail] = useState<RecipeV2 | null>(null)
  const [detailOpener, setDetailOpener] = useState<HTMLElement | null>(null)
  const [discoverIndex, setDiscoverIndex] = useState(() => Math.max(0, pilotRecipes.findIndex(({ id }) => !data.preferences[id]?.status)))
  const [discoverComplete, setDiscoverComplete] = useState(() => pilotRecipes.every(({ id }) => Boolean(data.preferences[id]?.status)))
  const [deferredIds, setDeferredIds] = useState<Set<string>>(() => new Set())
  const [reviewQueue, setReviewQueue] = useState<string[] | null>(null)
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [query, setQuery] = useState('')
  const [visibleLibraryCount, setVisibleLibraryCount] = useState(30)
  const [filter, setFilter] = useState('All')
  const [weekStart, setWeekStart] = useState(() => loadAcceptedWeekPlan(tryAppStorage()).envelope?.current.request.horizon.start ?? startOfWeek(todayIso()))
  const [includeOptional, setIncludeOptional] = useState(false)
  const [backupMessage, setBackupMessage] = useState<string | null>(null)
  const [scheduleTarget, setScheduleTarget] = useState<{ recipe: RecipeV2; returnFocus: HTMLElement | null } | null>(null)
  const [pickerTarget, setPickerTarget] = useState<{ date: string; meal: MealName; slot: MealSlot | undefined; returnFocus: HTMLElement } | null>(null)
  const [scheduleNotice, setScheduleNotice] = useState<{ message: string; weekStart: string } | null>(null)
  const scheduleNoticeActionRef = useRef<HTMLButtonElement>(null)
  const [pantryDialog, setPantryDialog] = useState<{ lot: PantryLot | null; newLotId: string; returnFocus: HTMLElement } | null>(null)
  const pantryAddButtonRef = useRef<HTMLButtonElement>(null)
  const [pantryQuery, setPantryQuery] = useState('')
  const [pantryFilter, setPantryFilter] = useState<'all' | 'soon' | 'none'>('all')
  const [deletePantryId, setDeletePantryId] = useState<string | null>(null)
  const planTimeZone = useMemo(() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } }, [])
  const v3MigrationSource = useMemo(() => loadPersonalDataV3MigrationSource(tryAppStorage(), classicData, recoveryBackup), [classicData, recoveryBackup])
  const v3Preview = useMemo(() => v3MigrationSource.data ? previewPersonalDataV3Migration(v3MigrationSource.data, { timeZone: planTimeZone, knownRecipeIds, ingredientCatalog: knownIngredientVariants, sourceRaw: v3MigrationSource.raw ?? undefined }) : null, [planTimeZone, v3MigrationSource])
  const savedV3 = useMemo(() => { void v3StorageRevision; return loadPersonalDataV3(tryAppStorage(), v3MigrationSource.data) }, [v3MigrationSource, v3StorageRevision])
  const week = useMemo(() => weekDates(weekStart), [weekStart])
  const weekEnd = week[6]
  const weekSlots = useMemo(() => data.plan.filter(({ date }) => date >= weekStart && date <= weekEnd), [data.plan, weekStart, weekEnd])
  const candidate = discoverComplete ? null : reviewQueue ? recipeMap.get(reviewQueue[0]) ?? null : pilotRecipes[discoverIndex % pilotRecipes.length]
  const reviewedCount = useMemo(() => pilotRecipes.filter(({ id }) => Boolean(data.preferences[id]?.status)).length, [data.preferences])
  const discoveryRemaining = useMemo(() => reviewQueue?.length ?? pilotRecipes.filter(({ id }) => !data.preferences[id]?.status && !deferredIds.has(id)).length, [data.preferences, deferredIds, reviewQueue])
  const previewRecipes = useMemo(() => {
    if (!candidate) return []
    if (reviewQueue) return reviewQueue.slice(1, 3).map((id) => recipeMap.get(id)).filter((recipe): recipe is RecipeV2 => Boolean(recipe))
    return Array.from({ length: pilotRecipes.length - 1 }, (_, index) => pilotRecipes[(discoverIndex + index + 1) % pilotRecipes.length])
      .filter(({ id }) => !data.preferences[id]?.status && !deferredIds.has(id) && id !== candidate.id)
      .slice(0, 2)
  }, [candidate, data.preferences, deferredIds, discoverIndex, reviewQueue])
  const completionUndoRef = useRef<HTMLButtonElement>(null)
  const preferenceFor = (recipeId: string) => data.preferences[recipeId] ?? emptyPreference()
  const openDetail = (recipe: RecipeV2, opener: HTMLElement) => { setDetailOpener(opener); setDetail(recipe) }
  const closeDetail = useCallback(() => setDetail(null), [])
  const openScheduler = (recipe: RecipeV2, opener: HTMLElement | null) => setScheduleTarget({ recipe, returnFocus: opener })
  const scheduleFromDetail = (recipe: RecipeV2) => { const opener = detailOpener; setDetail(null); openScheduler(recipe, opener) }

  const updatePreference = (recipeId: string, next: RecipePreference) => setData((current) => ({ ...current, preferences: { ...current.preferences, [recipeId]: next } }))
  const setStatus = (recipeId: string, status: PreferenceStatus) => updatePreference(recipeId, { ...preferenceFor(recipeId), status })
  const actOnCandidate = (status: PreferenceStatus | null) => {
    if (!candidate) return
    setHistory((current) => [...current, { recipeId: candidate.id, previous: data.preferences[candidate.id], index: discoverIndex, wasDeferred: deferredIds.has(candidate.id), reviewQueue: reviewQueue ? [...reviewQueue] : null }])
    if (reviewQueue) {
      if (status) setStatus(candidate.id, status)
      const remaining = reviewQueue.slice(1)
      if (remaining.length) setReviewQueue(remaining)
      else { setReviewQueue(null); setDiscoverComplete(true) }
      return
    }
    const excluded = new Set(deferredIds)
    excluded.add(candidate.id)
    if (!status) setDeferredIds(excluded)
    if (status) setStatus(candidate.id, status)
    const nextOffset = Array.from({ length: pilotRecipes.length - 1 }, (_, index) => index + 1).find((offset) => {
      const recipe = pilotRecipes[(discoverIndex + offset) % pilotRecipes.length]
      return !data.preferences[recipe.id]?.status && !excluded.has(recipe.id)
    })
    if (nextOffset) setDiscoverIndex((discoverIndex + nextOffset) % pilotRecipes.length)
    else setDiscoverComplete(true)
  }
  const undo = () => {
    const entry = history.at(-1)
    if (!entry) return
    setData((current) => { const preferences = { ...current.preferences }; if (entry.previous) preferences[entry.recipeId] = entry.previous; else delete preferences[entry.recipeId]; return { ...current, preferences } })
    setDeferredIds((current) => { const next = new Set(current); if (entry.wasDeferred) next.add(entry.recipeId); else next.delete(entry.recipeId); return next })
    setDiscoverIndex(entry.index); setReviewQueue(entry.reviewQueue ? [...entry.reviewQueue] : null); setDiscoverComplete(false); setHistory((current) => current.slice(0, -1))
  }
  const revisitDiscovery = () => {
    const deferredIndex = pilotRecipes.findIndex(({ id }) => deferredIds.has(id))
    if (deferredIndex >= 0) {
      setDiscoverIndex(deferredIndex)
      setDeferredIds(new Set())
      setReviewQueue(null)
    } else {
      setDiscoverIndex(0)
      setReviewQueue(pilotRecipes.map(({ id }) => id))
    }
    setDiscoverComplete(false)
  }

  useEffect(() => {
    if (!discoverComplete || !history.length || section !== 'discover') return
    const frame = window.requestAnimationFrame(() => completionUndoRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [discoverComplete, history.length, section])

  useEffect(() => {
    if (!scheduleNotice) return
    const frame = window.requestAnimationFrame(() => scheduleNoticeActionRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [scheduleNotice])

  const allTags = useMemo(() => ['All', 'Breakfast', 'Lunch', 'Dinner', 'Vegetarian', 'Vegan', 'Interested', 'Saved', 'Cooked'], [])
  const libraryRecipes = useMemo(() => pilotRecipes.filter((recipe) => {
    const text = [recipe.title, recipe.description, recipe.cuisine, recipe.source.publisher, ...recipe.tags, ...recipe.requirements.map((line) => ingredientNames.get(line.canonicalIngredientId) ?? '')].join(' ').toLowerCase()
    const preference = data.preferences[recipe.id] ?? emptyPreference()
    const matchesFilter = filter === 'All' || recipe.category === filter || recipe.tags.includes(filter) || (filter === 'Interested' && preference.status === 'interested') || (filter === 'Saved' && preference.status === 'saved') || (filter === 'Cooked' && preference.cooked)
    return matchesFilter && text.includes(query.trim().toLowerCase())
  }), [data.preferences, filter, query])

  const updateSlot = (slot: MealSlot, patch: Partial<MealSlot>) => setData((current) => ({ ...current, plan: upsertMealSlot(current.plan, { ...slot, ...patch }) }))
  const placeRecipe = (recipe: RecipeV2, date: string, meal: MealName, servings: number) => {
    const existing = data.plan.find((slot) => slot.date === date && slot.meal === meal)
    if (existing?.locked) return
    const slot: MealSlot = { id: existing?.id ?? `${date}-${meal.toLowerCase()}`, date, meal, recipeId: recipe.id, servings, locked: false }
    setData((current) => ({ ...current, plan: upsertMealSlot(current.plan, slot) }))
    const targetWeek = startOfWeek(date)
    setWeekStart(targetWeek)
    setScheduleNotice({ message: `${recipe.title} scheduled for ${friendlyDate(date)} ${meal} · ${servings} serving${servings === 1 ? '' : 's'}.`, weekStart: targetWeek })
    setScheduleTarget(null)
  }
  const chooseForSlot = (recipe: RecipeV2) => {
    if (!pickerTarget || pickerTarget.slot?.locked) return
    const servings = pickerTarget.slot?.recipeId === recipe.id ? pickerTarget.slot.servings : recipe.yield.planningServings.default
    placeRecipe(recipe, pickerTarget.date, pickerTarget.meal, servings)
    setPickerTarget(null)
  }

  const groceryLines = useMemo(() => buildGroceryList(pilotRecipes, canonicalIngredients, packageOffers, weekSlots.map((slot) => ({ recipeId: slot.recipeId, servings: slot.servings, selectionId: slot.id, label: `${friendlyDate(slot.date)} ${slot.meal} · ${recipeMap.get(slot.recipeId)?.title}` })), { includeOptional, pantryLots: data.pantry }), [weekSlots, includeOptional, data.pantry])
  const checkout = groceryLines.reduce((sum, line) => sum + (line.pricing?.estimatedCheckoutCost ?? 0), 0)
  const consumed = groceryLines.reduce((sum, line) => sum + (line.pricing?.estimatedConsumptionCost ?? 0), 0)
  const unresolvedPurchaseCount = groceryLines.filter((line) => !line.pricing && (line.pantry.toBuy === null || line.pantry.toBuy.amount > 0)).length
  const optionalCount = weekSlots.reduce((count, slot) => count + (recipeMap.get(slot.recipeId)?.requirements.filter(({ optional }) => optional).length ?? 0), 0)
  const groceryKey = (ingredientId: string, variantId: string) => `${weekStart}:${ingredientId}:${variantId}`
  const acceptedPlan = section === 'grocery' ? loadAcceptedWeekPlan(tryAppStorage()).envelope : null
  const generatedPlanForWeek = savedWeekFor(acceptedPlan, weekStart)
  const personalLibrary = section === 'pantry' || section === 'plan' ? inspectPersonalRecipeLibrary(tryAppStorage()).library : null
  const pantryIngredients = personalLibrary ? personalIngredientCatalog(personalLibrary, canonicalIngredients) : canonicalIngredients
  const ingredientMap = new Map(pantryIngredients.map((ingredient) => [ingredient.id, ingredient]))

  const downloadBackup = (contents: string, filename: string) => {
    const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }))
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url)
  }
  const exportBackup = () => { downloadBackup(exportPersonalData(classicData), `recipe-lab-backup-${todayIso()}.json`); setBackupMessage('Current personal data exported.') }
  const exportRecoveryBackup = () => { if (recoveryBackup) { downloadBackup(recoveryBackup, `recipe-lab-recovery-${todayIso()}.json`); setBackupMessage('Original recovery backup exported.') } }
  const exportV3SourceBackup = () => { if (v3MigrationSource.raw) downloadBackup(v3MigrationSource.raw, `recipe-lab-original-${todayIso()}.json`) }
  const exportV3RecoveryBackup = () => { if (savedV3.recoveryBackup) downloadBackup(savedV3.recoveryBackup, `recipe-lab-v3-recovery-${todayIso()}.json`) }
  const saveV3Preview = () => {
    if (!v3Preview) return { persisted: false, error: v3MigrationSource.error ?? 'The original planner could not be prepared safely.' }
    const result = commitPersonalDataV3(tryAppStorage(), v3Preview.data, { replaceExisting: Boolean(savedV3.data || savedV3.recoveryBackup) })
    if (result.persisted) setV3StorageRevision((current) => current + 1)
    return result
  }
  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const imported = importPersonalData(await file.text(), knownRecipeIds, knownIngredientVariants)
      const result = replaceData(imported)
      setBackupMessage(result.persisted ? 'Backup imported and persisted to this browser.' : 'Backup imported into temporary memory only. Export JSON now to keep a recoverable copy.')
    } catch (error) { setBackupMessage(error instanceof Error ? error.message : 'Backup import failed. Existing personal data was not changed.') }
    event.target.value = ''
  }

  const savePantryLot = (lot: PantryLot) => {
    try {
      if (!operations.pantry && knownIngredientVariants.get(lot.canonicalIngredientId)?.has(lot.variantId) && !stock.error) {
        setData((current) => ({ ...current, pantry: current.pantry.some(({ id }) => id === lot.id) ? current.pantry.map((item) => item.id === lot.id ? lot : item) : [...current.pantry, lot] }))
      } else updateOperations((current) => {
        const lots = current.pantry ?? classicData.pantry
        return { ...current, pantry: lots.some(({ id }) => id === lot.id) ? lots.map((item) => item.id === lot.id ? lot : item) : [...lots, lot] }
      })
      setBackupMessage(null)
    } catch (error) { setBackupMessage(error instanceof Error ? error.message : 'Could not save pantry stock.'); return }
    setPantryDialog(null)
    window.requestAnimationFrame(() => pantryAddButtonRef.current?.focus())
  }
  const openNewPantryLot = (returnFocus: HTMLElement) => {
    let index = 1
    while (data.pantry.some(({ id }) => id === `pantry-lot-${index}`)) index += 1
    setPantryDialog({ lot: null, newLotId: `pantry-lot-${index}`, returnFocus })
  }
  const removePantryLot = (id: string) => {
    try {
      if (!operations.pantry && !stock.error) setData((current) => ({ ...current, pantry: current.pantry.filter((lot) => lot.id !== id) }))
      else updateOperations((current) => ({ ...current, pantry: (current.pantry ?? classicData.pantry).filter((lot) => lot.id !== id) }))
      setBackupMessage(null)
    } catch (error) { setBackupMessage(error instanceof Error ? error.message : 'Could not update pantry stock.'); return }
    setDeletePantryId(null)
    window.requestAnimationFrame(() => pantryAddButtonRef.current?.focus())
  }
  const pantryLots = (() => {
    const stateOrder: Record<PantryDateState, number> = { expired: 0, soon: 1, later: 2, none: 3 }
    return data.pantry.filter((lot) => {
      const ingredient = ingredientMap.get(lot.canonicalIngredientId)
      const variant = ingredient?.variants.find(({ id }) => id === lot.variantId)
      const text = `${ingredient?.displayName ?? ''} ${variant?.label ?? ''} ${lot.note}`.toLowerCase()
      const dateState = pantryDateState(lot.bestBy, todayIso())
      const matchesFilter = pantryFilter === 'all' || (pantryFilter === 'soon' && (dateState === 'expired' || dateState === 'soon')) || (pantryFilter === 'none' && dateState === 'none')
      return matchesFilter && text.includes(pantryQuery.trim().toLowerCase())
    }).sort((left, right) => stateOrder[pantryDateState(left.bestBy, todayIso())] - stateOrder[pantryDateState(right.bestBy, todayIso())] || (left.bestBy ?? '9999').localeCompare(right.bestBy ?? '9999'))
  })()

  if (!loaded) return <main className="state-page"><p>Loading your Recipe Lab…</p></main>
  return <div className="app-shell">
    <header className="app-header"><button type="button" className="brand" onClick={() => setSection('discover')}><span>R</span><b>Recipe Lab</b><small>Private kitchen</small></button><nav aria-label="Primary">{(['discover','library','plan','pantry','grocery'] as Section[]).map((item) => <button key={item} type="button" aria-current={section === item ? 'page' : undefined} aria-label={item[0].toUpperCase() + item.slice(1)} onClick={() => setSection(item)}>{item[0].toUpperCase() + item.slice(1)}{item === 'plan' && weekSlots.length ? <span>{weekSlots.length}</span> : item === 'pantry' && data.pantry.length ? <span>{data.pantry.length}</span> : null}</button>)}</nav><div className="privacy-note">Local only · no account</div></header>
    {stock.error ? <div className="storage-banner" role="status">{stock.error}</div> : null}
    {storageError || recoveryBackup ? <div className="storage-banner" role="status"><span>{storageError}</span>{recoveryBackup ? <button type="button" onClick={exportRecoveryBackup}>Export recovery backup</button> : null}</div> : null}

    {section === 'discover' ? <main className="discover-page"><section className="discover-intro"><div><p className="eyebrow">Find your next meal</p><h1>Recipes worth<br/><em>coming back to.</em></h1><p>Swipe, use the arrow keys, or choose a button. Passing never removes a recipe from your library.</p></div><aside><strong>{reviewedCount}</strong><span>recipes reviewed</span><strong>{data.plan.length}</strong><span>meals scheduled</span></aside></section>
      <section className="discovery-stage" aria-labelledby="discover-title">{candidate ? <DiscoveryDeck recipe={candidate} previewRecipes={previewRecipes} preference={preferenceFor(candidate.id)} remaining={discoveryRemaining} reviewed={reviewedCount} total={pilotRecipes.length} canUndo={Boolean(history.length)} formatMinutes={formatMinutes} preferenceLabel={preferenceLabel} onDecision={actOnCandidate} onOpen={(opener) => openDetail(candidate, opener)} onSchedule={(opener) => openScheduler(candidate, opener)} onUndo={undo}/> : <div className="empty-state discovery-complete"><span>✓</span><h2 id="discover-title">You reached the end for now.</h2><p>{deferredIds.size ? `${deferredIds.size} deferred recipe${deferredIds.size === 1 ? '' : 's'} can be revisited without changing your saved choices.` : 'Every recipe has a saved choice. You can review them again or browse the complete library.'}</p><div>{history.length ? <button ref={completionUndoRef} type="button" onClick={undo}>↶ Undo last choice</button> : null}<button type="button" onClick={revisitDiscovery}>{deferredIds.size ? 'Revisit deferred recipes' : 'Review choices again'}</button><button type="button" onClick={() => setSection('library')}>Browse all recipes</button></div></div>}</section>
    </main> : null}

    {section === 'library' ? <main className="content-page"><section className="page-heading"><div><p className="eyebrow">All recipes</p><h1>Your recipe library</h1><p>Every recipe stays discoverable, including anything you passed.</p></div><div className="backup-card"><HouseholdTransfer/><details><summary>Original planner backup</summary><strong>Your data</strong><span>{persistent ? (usingCloudStorage() ? 'Saved in your account' : 'Saved in this browser') : 'Temporary memory only — export to keep a copy'}</span><div><button type="button" onClick={exportBackup}>Export JSON</button>{!usingCloudStorage() ? <label className="button-label">Import JSON<input type="file" accept="application/json" onChange={importBackup}/></label> : null}</div>{backupMessage ? <small role="status">{backupMessage}</small> : null}</details></div></section><CuratedLibrary/><section className="browse-tools"><label><span className="sr-only">Search all recipes</span><input value={query} onChange={(event) => { setQuery(event.target.value); setVisibleLibraryCount(30) }} placeholder="Search recipes, ingredients, or cuisines…"/></label><div className="filter-row" aria-label="Recipe filters">{allTags.map((tag) => <button type="button" key={tag} className={filter === tag ? 'active' : ''} aria-pressed={filter === tag} onClick={() => { setFilter(tag); setVisibleLibraryCount(30) }}>{tag}</button>)}</div><p>{libraryRecipes.length} of {pilotRecipes.length} recipes</p></section>{libraryRecipes.length ? <section className="browse-grid">{libraryRecipes.slice(0, visibleLibraryCount).map((recipe) => <BrowseCard key={recipe.id} recipe={recipe} preference={preferenceFor(recipe.id)} onStatus={(status) => setStatus(recipe.id, status)} onOpen={(opener) => openDetail(recipe, opener)} onSchedule={(opener) => openScheduler(recipe, opener)}/>)}</section> : <section className="empty-state"><span>⌕</span><h2>No recipes match</h2><p>Try another search or clear the active filter.</p><button type="button" onClick={() => { setQuery(''); setFilter('All') }}>Clear filters</button></section>}{libraryRecipes.length > visibleLibraryCount ? <button className="primary" type="button" onClick={() => setVisibleLibraryCount((count) => count + 30)}>Show more recipes</button> : null}</main> : null}

    {section === 'plan' ? showV3Preview ? v3Preview ? <V3PlannerPreview preview={v3Preview} saved={savedV3} pantryLots={pantry} operations={operations} onOperations={updateOperations} weekStart={weekStart} recipes={recipeMap} onWeekChange={setWeekStart} onExit={() => setShowV3Preview(false)} onDownloadBackup={exportV3SourceBackup} onDownloadRecovery={exportV3RecoveryBackup} onCommit={saveV3Preview} onGrocery={() => setSection('grocery')}/> : <V3MigrationBlocked error={v3MigrationSource.error ?? 'The original planner could not be validated.'} canDownloadRaw={Boolean(v3MigrationSource.raw)} onExit={() => setShowV3Preview(false)} onDownloadRaw={exportV3SourceBackup}/> : <main className="content-page"><section className="page-heading compact"><div><p className="eyebrow">Weekly plan</p><h1>Make the week yours.</h1><p>Scan the week, then add, swap, resize, or lock meals explicitly.</p><div className="section-jumps"><button type="button" className="preview-planner-button" onClick={() => setShowV3Preview(true)}>Preview New Planner</button><button type="button" onClick={() => setSection('pantry')}>Check Pantry</button><button type="button" onClick={() => setSection('grocery')}>View Grocery</button></div></div><WeekNavigation weekStart={weekStart} onChange={setWeekStart}/></section>{weekSlots.length === 0 ? <div className="plan-empty"><span>7 days · 21 open slots</span><strong>Nothing planned yet — exactly as it should be.</strong><p>Choose a slot and search the complete recipe collection. Recipe Lab never fills your calendar for you.</p></div> : null}<section className="week-grid">{week.map((date) => <article className="day-column" key={date}><header><span>{friendlyDate(date,{weekday:'short'})}</span><strong>{friendlyDate(date,{month:'short',day:'numeric'})}</strong></header>{MEALS.map((meal) => { const slot = data.plan.find((item) => item.date === date && item.meal === meal); const recipe = slot ? recipeMap.get(slot.recipeId) : null; return <div className={`meal-slot ${slot ? 'filled' : ''}`} key={meal}><div className="slot-heading"><span>{meal}</span>{slot?.locked ? <b>Locked</b> : null}</div>{slot && recipe ? <><strong className="slot-recipe">{recipe.emoji} {recipe.title}</strong><small>{slot.servings} serving{slot.servings === 1 ? '' : 's'}</small><div className="slot-meta"><label>People<input aria-label={`${meal} people for ${friendlyDate(date)}`} type="number" min="1" step="1" disabled={slot.locked} value={slot.servings} onChange={(event) => updateSlot(slot,{servings:Math.max(1,Number(event.target.value))})}/></label><button type="button" disabled={slot.locked} aria-label={`Swap recipe for ${friendlyDate(date)} ${meal}`} onClick={(event) => setPickerTarget({ date, meal, slot, returnFocus: event.currentTarget })}>Swap</button><button type="button" aria-pressed={slot.locked} onClick={() => setData((current) => ({ ...current, plan: toggleMealLock(current.plan, slot.id) }))}>{slot.locked ? 'Unlock' : 'Lock'}</button><button type="button" disabled={slot.locked} aria-label={`Remove ${meal} for ${friendlyDate(date)}`} onClick={() => setData((current) => ({ ...current, plan: removeMealSlot(current.plan, slot.id) }))}>Remove</button></div></> : <><button type="button" className="empty-slot-button" aria-label={`Choose recipe for ${friendlyDate(date)} ${meal}`} onClick={(event) => setPickerTarget({ date, meal, slot: undefined, returnFocus: event.currentTarget })}>＋ Choose recipe</button><small>Open slot</small></>}</div>})}</article>)}</section></main> : null}

    {section === 'pantry' ? <main className="content-page pantry-page"><section className="page-heading compact"><div><p className="eyebrow">Manual pantry</p><h1>Use what you have.</h1><p>Track exact lots and optional best-by dates. Planning estimates availability but never consumes inventory.</p><div className="section-jumps"><button type="button" onClick={() => setSection('plan')}>← Weekly Plan</button><button type="button" onClick={() => setSection('grocery')}>View Grocery →</button></div></div><div className="pantry-summary"><strong>{data.pantry.length}</strong><span>recorded lot{data.pantry.length === 1 ? '' : 's'}</span><button ref={pantryAddButtonRef} type="button" className="primary" onClick={(event) => openNewPantryLot(event.currentTarget)}>＋ Add pantry item</button></div></section><section className="pantry-disclosure"><strong>Planning estimate only</strong><span>Estimates use dated stock before its best-by date. Confirming a purchase adds stock. Confirming batch preparation deducts known amounts.</span></section><section className="browse-tools pantry-tools"><label><span className="sr-only">Search pantry</span><input value={pantryQuery} onChange={(event) => setPantryQuery(event.target.value)} placeholder="Search pantry items or notes…"/></label><div className="filter-row" aria-label="Pantry filters">{([['all','All'],['soon','Use soon'],['none','No date']] as const).map(([value,label]) => <button type="button" key={value} className={pantryFilter === value ? 'active' : ''} aria-pressed={pantryFilter === value} onClick={() => setPantryFilter(value)}>{label}</button>)}</div><p>{pantryLots.length} shown</p></section>{data.pantry.length === 0 ? <section className="empty-state pantry-empty"><span>🫙</span><h2>Your pantry starts empty</h2><p>Add only inventory you actually have. Recipe Lab will never fabricate pantry quantities.</p><button type="button" onClick={(event) => openNewPantryLot(event.currentTarget)}>Add first pantry item</button></section> : pantryLots.length === 0 ? <section className="empty-state"><span>⌕</span><h2>No pantry lots match</h2><button type="button" onClick={() => { setPantryQuery(''); setPantryFilter('all') }}>Clear filters</button></section> : <section className="pantry-grid">{pantryLots.map((lot) => { const ingredient = ingredientMap.get(lot.canonicalIngredientId); const variant = ingredient?.variants.find(({ id }) => id === lot.variantId); const dateState = pantryDateState(lot.bestBy, todayIso()); return <article className={`pantry-card ${dateState}`} key={lot.id}><header><div><p>{variant?.label ?? lot.variantId}</p><h2>{ingredient?.displayName ?? lot.canonicalIngredientId}</h2></div><span className="date-status">{dateState === 'expired' ? 'Past best-by' : dateState === 'soon' ? 'Use soon' : dateState === 'later' ? 'Dated' : 'No date'}</span></header><strong className="pantry-quantity">{formatAmount(lot.quantity)} <small>{lot.unit}</small></strong>{lot.bestBy ? <p className="best-by">Best by {friendlyDate(lot.bestBy,{month:'long',day:'numeric',year:'numeric'})}</p> : <p className="best-by">No best-by date recorded</p>}{lot.note ? <p className="pantry-note-text">{lot.note}</p> : null}<footer><button type="button" onClick={(event) => setPantryDialog({ lot, newLotId: lot.id, returnFocus: event.currentTarget })}>Edit</button>{deletePantryId === lot.id ? <><span>Delete this lot?</span><button type="button" className="danger" onClick={() => removePantryLot(lot.id)}>Confirm delete</button><button type="button" onClick={() => setDeletePantryId(null)}>Cancel</button></> : <button type="button" onClick={() => setDeletePantryId(lot.id)}>Delete</button>}</footer>{dateState === 'expired' ? <small className="safety-copy">A passed best-by date does not by itself determine safety or disposal.</small> : null}</article>})}</section>}{backupMessage ? <p role="status">{backupMessage}</p> : null}<PreparedRemainders operations={operations} onUpdate={updateOperations}/></main> : null}

    {section === 'grocery' && generatedPlanForWeek ? <main className="content-page grocery-page">
      <section className="page-heading compact">
        <div><p className="eyebrow">Saved generated week</p><h1>One weekly grocery list.</h1>
        <p>Cooking batches are counted once. Confirmed cooking and purchases update what is left to buy. Checkmarks stay {usingCloudStorage() ? "with this kitchen" : "in this browser"}.</p>
        <div className="section-jumps"><button type="button" onClick={() => setSection('plan')}>← Weekly Plan</button><button type="button" onClick={() => setSection('pantry')}>Manage Pantry</button></div></div>
        <WeekNavigation weekStart={weekStart} onChange={setWeekStart}/>
      </section>
      <AcceptedWeekGrocery envelope={generatedPlanForWeek} operations={operations} pantry={pantry} onUpdate={updateOperations}/>
    </main> : null}
    {section === 'grocery' && !generatedPlanForWeek ? <main className="content-page grocery-page"><section className="page-heading compact"><div><p className="eyebrow">Plan + pantry</p><h1>One weekly grocery list.</h1><p>{friendlyDate(weekStart,{month:'long',day:'numeric'})}–{friendlyDate(weekEnd,{month:'long',day:'numeric'})} · {weekSlots.length} classic scheduled meal{weekSlots.length === 1 ? '' : 's'} · pantry-aware without consuming inventory</p><div className="section-jumps"><button type="button" onClick={() => setSection('plan')}>← Weekly Plan</button><button type="button" onClick={() => setSection('pantry')}>Manage Pantry</button></div></div><WeekNavigation weekStart={weekStart} onChange={setWeekStart}/></section>{weekSlots.length === 0 ? <section className="empty-state"><span>🧺</span><h2>Your list is waiting for a plan</h2><p>Add meals to this week and the normalized grocery list will appear here automatically.</p><button type="button" onClick={() => setSection('plan')}>Plan this week</button></section> : <><section className="grocery-toolbar"><label><input type="checkbox" checked={includeOptional} onChange={(event) => setIncludeOptional(event.target.checked)}/> Include {optionalCount} optional item{optionalCount === 1 ? '' : 's'}</label><p>Pantry coverage is a weekly estimate. Checking items and switching weeks never changes pantry quantities.</p></section><section className="cost-strip"><div><span>Priced-items remaining checkout subtotal</span><strong>${checkout.toFixed(2)}</strong><small>After safe pantry matches · hypothetical prices</small></div><div><span>Priced-items estimated remaining consumption subtotal</span><strong>${consumed.toFixed(2)}</strong><small>Prorated hypothetical use</small></div><div><span>Unpriced or unresolved</span><strong>{unresolvedPurchaseCount}</strong><small>Never treated as $0</small></div></section><section className="integrated-grocery">{groceryLines.map((line) => { const key = groceryKey(line.canonicalIngredientId,line.variantId); const checked = data.checkedGroceries[key] ?? false; const needsReview = line.unresolved || line.pantry.reviewLotIds.length > 0; return <article key={key} className={`${needsReview ? 'unresolved' : ''} ${checked ? 'checked' : ''}`}><label className="grocery-check"><input type="checkbox" checked={checked} onChange={(event) => setData((current) => ({ ...current, checkedGroceries: { ...current.checkedGroceries, [key]: event.target.checked } }))}/><span><strong>{line.name}</strong><small>{line.variant}{line.optional ? ' · optional' : ''}</small></span></label>{needsReview ? <span className="review-badge">Needs review</span> : null}<div className="coverage-grid"><div><span>Required</span><strong>{line.total ? `${formatAmount(line.total.amount)} ${line.total.unit}` : 'Unresolved'}</strong>{line.unresolved && line.knownSubtotal.amount ? <small>Known {formatAmount(line.knownSubtotal.amount)} {line.knownSubtotal.unit} + unresolved</small> : null}</div><div><span>In pantry</span><strong>{formatAmount(line.pantry.applied.amount)} {line.pantry.applied.unit}</strong>{line.pantry.available.amount > line.pantry.applied.amount ? <small>{formatAmount(line.pantry.available.amount)} available total</small> : null}</div><div><span>To buy</span><strong>{line.pantry.toBuy ? `${formatAmount(line.pantry.toBuy.amount)} ${line.pantry.toBuy.unit}` : 'Needs review'}</strong>{!line.pantry.toBuy && line.pantry.knownToBuy.amount ? <small>Known minimum {formatAmount(line.pantry.knownToBuy.amount)} {line.pantry.knownToBuy.unit}</small> : null}</div></div>{line.pantry.reviewLotIds.length ? <p className="pantry-mismatch">{line.pantry.reviewLotIds.length} pantry lot{line.pantry.reviewLotIds.length === 1 ? '' : 's'} with an incompatible form or unit was not subtracted.</p> : null}<details><summary>{line.contributions.length} scheduled contribution{line.contributions.length === 1 ? '' : 's'}</summary><ul>{line.contributions.map((contribution) => <li key={`${contribution.selectionId}:${contribution.requirementId}`}><span>{contribution.label}</span><b>{contribution.amount === null ? contribution.note : `${formatAmount(contribution.amount)} ${contribution.unit}`}</b><small>{contribution.originalText}</small></li>)}</ul></details>{line.pantry.toBuy?.amount === 0 && !line.unresolved ? <footer><span>Covered by matching pantry inventory</span><span>No package estimate needed</span></footer> : line.pricing ? <footer><span>{line.pricing.packages} package{line.pricing.packages === 1 ? '' : 's'} · ${line.pricing.estimatedCheckoutCost.toFixed(2)} checkout</span><span>{formatAmount(line.pricing.unused.amount)} {line.pricing.unused.unit} usable remainder after purchase</span></footer> : <footer>Remaining cost unknown — never treated as $0</footer>}</article>})}</section></>}</main> : null}

    {scheduleNotice ? <div className="schedule-toast" role="status"><span>{scheduleNotice.message}</span><button ref={scheduleNoticeActionRef} type="button" onClick={() => { setWeekStart(scheduleNotice.weekStart); setSection('plan'); setScheduleNotice(null) }}>View week</button><button type="button" aria-label="Dismiss scheduling confirmation" onClick={() => setScheduleNotice(null)}>×</button></div> : null}
    <footer className="app-footer"><span>Recipe Lab · {usingCloudStorage() ? "saved in your account" : "saved in this browser"}</span><span>Public prototype · source rights not cleared</span></footer>
    {detail ? <RecipeDetail recipe={detail} preference={preferenceFor(detail.id)} onPreference={(next) => updatePreference(detail.id,next)} onSchedule={() => scheduleFromDetail(detail)} onClose={closeDetail} returnFocus={detailOpener}/> : null}
    {scheduleTarget ? <ScheduleRecipeDialog recipe={scheduleTarget.recipe} selectedWeek={weekStart} plan={data.plan} recipeTitles={new Map(pilotRecipes.map(({ id, title }) => [id, title]))} returnFocus={scheduleTarget.returnFocus} onClose={() => setScheduleTarget(null)} onSchedule={(date, meal, servings) => placeRecipe(scheduleTarget.recipe, date, meal, servings)}/> : null}
    {pickerTarget ? <RecipePickerDialog date={pickerTarget.date} meal={pickerTarget.meal} existing={pickerTarget.slot} recipes={pilotRecipes} preferences={data.preferences} returnFocus={pickerTarget.returnFocus} onClose={() => setPickerTarget(null)} onChoose={chooseForSlot}/> : null}
    {pantryDialog ? <PantryLotDialog ingredients={pantryIngredients} lot={pantryDialog.lot} newLotId={pantryDialog.newLotId} returnFocus={pantryDialog.returnFocus} onClose={() => setPantryDialog(null)} onSave={savePantryLot}/> : null}
  </div>
}

function WeekNavigation({ weekStart, onChange }: { weekStart: string; onChange: (week: string) => void }) {
  return <div className="week-navigation" aria-label="Week navigation"><button type="button" aria-label="Previous week" onClick={() => onChange(shiftWeek(weekStart,-1))}>←</button><div><span>Week of</span><strong>{friendlyDate(weekStart,{month:'long',day:'numeric',year:'numeric'})}</strong></div><button type="button" onClick={() => onChange(startOfWeek(todayIso()))}>Today</button><button type="button" aria-label="Next week" onClick={() => onChange(shiftWeek(weekStart,1))}>→</button></div>
}

export default App
