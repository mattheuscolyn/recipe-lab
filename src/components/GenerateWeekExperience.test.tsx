import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { GenerateWeekExperience } from './GenerateWeekExperience'
import { canonicalIngredients } from '../data/pilotCatalog'
import { buildPersonalRecipeRevision, emptyPersonalRecipeLibrary, savePersonalRecipeRevision } from '../domain/personalRecipesV3'
import { AcceptedWeekGrocery } from './AcceptedWeekPlan'
import { libraryIngredients } from '../data/ingredientCatalog'
import { buildGenerateWeekPreviewRequest } from '../domain/generateWeekPreview'
import { generateWeekDraft } from '../domain/weekGeneratorV3'
import { personalDataV3Schema } from '../domain/personalDataV3'
import { commitAcceptedWeekPlan, loadAcceptedWeekPlan, reviewWeekDraftAcceptance } from '../domain/weekDraftAcceptanceV3'
import { emptyWeeklyOperations } from '../domain/weeklyOperations'
import { createBasketPricer, loadPackageOffers, savePriceOption } from '../domain/basketPricing'
import { PackagePurchaseChoice } from './PackagePurchaseChoice'

beforeEach(() => window.localStorage.clear())

describe('Generate Week interactive preview', () => {
  it('explains how to start when no planning recipes are available', async () => {
    const user = userEvent.setup()
    const manage = vi.fn()
    render(<GenerateWeekExperience weekStart="2027-06-07" timeZone="America/Los_Angeles" pantry={[]} onWeekChange={() => undefined} onManageRecipes={manage}/>)
    expect(screen.getByText('0 recipes available')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Generate my week' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Generate my week' })).toHaveAccessibleDescription(/add and enable a recipe/i)
    await user.click(screen.getByRole('link', { name: /manage recipes/i }))
    expect(manage).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Add recipe' })).not.toBeInTheDocument()
  })

  it('keeps recipe history and editing in My Recipes while Plan reads the collection', async () => {
    const ingredient = canonicalIngredients[0]
    savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), {
      personalRecipeId: '90000000-0000-4000-8000-000000000099', revision: 1, title: 'Our Test Tacos', description: 'A household taco dinner for lifecycle testing.', sourceUrl: null, notes: '', storageNotes: '', emoji: '🌮', servings: 2, activeMinutes: 20, totalMinutes: 30, mealRoles: ['dinner'], ingredients: [{ ingredientId: ingredient.id, variantId: ingredient.variants[0].id, amount: 2, unit: ingredient.baseUnit, optional: false }], authorshipConfirmed: true, authorshipStatement: 'I wrote this household recipe and can use it privately.', freshUseReviewed: true, createdAt: '2026-11-22T12:00:00.000Z', updatedAt: '2026-11-22T12:00:00.000Z',
    }, canonicalIngredients)
    const user = userEvent.setup()
    render(<App/>)
    await user.click(screen.getByRole('button', { name: 'Plan' }))
    expect(screen.getByText('1 recipe available')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Generate my week' })).toBeEnabled()
    await user.click(screen.getByRole('checkbox', { name: 'dinner' }))
    expect(screen.getByRole('button', { name: 'Generate my week' })).toHaveAccessibleDescription(/select a meal/i)
    await user.click(screen.getByRole('link', { name: /manage recipes/i }))
    await user.click(screen.getByText('Recipe options', { exact: true }))
    await user.click(screen.getByText('History', { exact: true }))
    expect(screen.getByText(/Version 1/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Edit recipe' }))
    expect(screen.getByRole('heading', { name: 'Edit recipe' })).toBeInTheDocument()
    expect(screen.getByDisplayValue('Our Test Tacos')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save recipe' })).toBeEnabled()
  })

  it('keeps an isolated grocery checklist after refresh and scopes it to the accepted plan', async () => {
    const storage = window.localStorage
    const ingredient = libraryIngredients.find(({ id }) => id === 'ingredient-tofu')!
    const variantId = 'variant-tofu-silken'
    const now = '2026-12-01T20:00:00.000Z'
    savePriceOption({ ingredientId: ingredient.id, variantId, product: 'Small silken tofu', amount: 14, unit: 'oz_mass', dollars: 2, perishable: true, source: 'observed' }, storage)
    savePriceOption({ ingredientId: ingredient.id, variantId, product: 'Large silken tofu', amount: 20, unit: 'oz_mass', dollars: 4.5, perishable: true, source: 'observed' }, storage)
    const recipe = buildPersonalRecipeRevision({
      personalRecipeId: '90000000-0000-4000-8000-000000000098', revision: 1, title: 'Test tofu dinner', description: 'Isolated grocery test.', sourceUrl: null, notes: '', storageNotes: '', emoji: '🍽️', servings: 2, activeMinutes: 15, totalMinutes: 20, mealRoles: ['dinner'],
      ingredients: [{ ingredientId: ingredient.id, variantId, amount: 30, unit: 'oz_mass', optional: false }], authorshipConfirmed: true, authorshipStatement: 'This is a household recipe for verification.', freshUseReviewed: true, createdAt: now, updatedAt: now,
    }, libraryIngredients)
    const request = buildGenerateWeekPreviewRequest({
      weekStart: '2026-11-30', timeZone: 'America/Los_Angeles', mode: 'real',
      includedMeals: { breakfast: false, lunch: false, dinner: true }, dinnerDays: [2],
      portions: { breakfast: 1, lunch: 1, dinner: 2 }, sundayPrep: false, maxDinnerActiveMinutes: 45,
      officeLunches: true, avoidedRecipeIds: [], preferredRecipeIds: [], pantry: [], personalRecipes: [recipe], prices: loadPackageOffers(libraryIngredients, storage),
    })
    const draft = generateWeekDraft({ request, ingredients: libraryIngredients, options: { maxSearchNodes: 25 } })
    const current = personalDataV3Schema.parse({ schemaVersion: 3, preferences: {}, plan: [], checkedGroceries: {}, pantry: [], mealRequirements: [], cookEvents: [], batches: [], allocations: [], preparedFoodLots: [], tasks: [], legacyRecipeChoices: [], migrationRecovery: null })
    const key = `${ingredient.id}:${variantId}`
    const draftSelection = createBasketPricer(libraryIngredients, request.prices!)(draft.groceryDemand).selections.get(key)!
    const alternative = draftSelection.alternatives.find((option) => option.checkout === 9)!
    const choose = vi.fn()
    const planner = render(<PackagePurchaseChoice name="Tofu Silken" selection={draftSelection} onChoose={choose}/>)
    const user = userEvent.setup()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Package options for Tofu Silken' }), alternative.id)
    expect(choose).toHaveBeenCalledWith(alternative.id)
    planner.unmount()
    const candidate = reviewWeekDraftAcceptance({ mode: 'real', request: { ...request, packageChoices: { [key]: alternative.id } }, draft, current, acceptedAt: now }).candidate!
    expect(commitAcceptedWeekPlan(storage, candidate, { expectedFingerprint: null, activationEnabled: true }).persisted).toBe(true)
    const envelope = loadAcceptedWeekPlan(storage).envelope!
    const props = { operations: emptyWeeklyOperations(), pantry: [] }
    const first = render(<AcceptedWeekGrocery envelope={envelope} {...props}/>)
    const aisle = screen.getByRole('heading', { name: 'Refrigerated' }).parentElement!
    expect(within(aisle).getAllByText('30 oz').filter((element) => element.closest('.coverage-grid'))).toHaveLength(2)
    expect(within(aisle).getByText(/2 × Large silken tofu.*20 oz.*\$9\.00/)).toBeVisible()
    expect(screen.getByText('To buy after pantry').parentElement).toHaveTextContent('$9.00')
    const checkbox = screen.getByRole('checkbox', { name: /tofu/i })
    checkbox.focus()
    expect(checkbox).toHaveFocus()
    await user.keyboard(' ')
    expect(screen.getByRole('checkbox', { name: /tofu/i })).toBeChecked()
    first.unmount()
    const refreshed = render(<AcceptedWeekGrocery envelope={loadAcceptedWeekPlan(storage).envelope!} {...props}/>)
    expect(screen.getByRole('checkbox', { name: /tofu/i })).toBeChecked()
    refreshed.rerender(<AcceptedWeekGrocery envelope={{ ...envelope, current: { ...envelope.current, acceptedAt: '2026-12-01T21:00:00.000Z' } }} {...props}/>)
    expect(screen.getByRole('checkbox', { name: /tofu/i })).not.toBeChecked()
  })
})
