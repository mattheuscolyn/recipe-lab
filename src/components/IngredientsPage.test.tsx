import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { IngredientsPage } from './IngredientsPage'
import { buildPersonalRecipeRevision, PERSONAL_RECIPE_STORAGE_KEY, type PersonalRecipeInput } from '../domain/personalRecipesV3'
import { libraryIngredients } from '../data/ingredientCatalog'

beforeEach(() => window.localStorage.clear())
const testIngredient = 'Test sea greens'
const ingredientCard = () => screen.getByRole('heading', { name: testIngredient }).closest('article')!

describe('Ingredients page', () => {
  it('creates and renames an ingredient, displays saved package prices after reload, and filters results', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<IngredientsPage/>)
    await user.click(screen.getByRole('button', { name: 'Add ingredient' }))
    await user.type(screen.getByLabelText('Ingredient name'), 'Olive oil')
    await user.click(screen.getByRole('button', { name: 'Save ingredient' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/already|matches Olive oil/i)
    await user.clear(screen.getByLabelText('Ingredient name'))
    await user.type(screen.getByLabelText('Ingredient name'), 'Test greens')
    await user.type(screen.getByLabelText(/aliases/i), 'Sea test leaves')
    await user.click(screen.getByRole('button', { name: 'Save ingredient' }))
    await user.click(screen.getByRole('button', { name: 'Edit ingredient' }))
    await user.clear(screen.getByLabelText('Ingredient name'))
    await user.type(screen.getByLabelText('Ingredient name'), testIngredient)
    await user.click(screen.getByRole('button', { name: 'Save ingredient' }))
    await user.click(within(ingredientCard()).getByText('No price'))
    await user.click(within(ingredientCard()).getByRole('button', { name: 'Add price' }))
    await user.type(screen.getByLabelText(/product or brand/i), 'Test Greens Bunch')
    await user.type(screen.getByLabelText('Store'), 'Market')
    await user.type(screen.getByLabelText('Package quantity'), '1')
    await user.selectOptions(screen.getByLabelText('Package unit'), 'bunch')
    await user.type(screen.getByLabelText(/regular package price/i), '5')
    await user.click(screen.getByLabelText(/prefer this option/i))
    await user.click(screen.getByRole('button', { name: 'Save price' }))
    expect(screen.getByText(/price saved. planning still needs/i)).toBeVisible()
    const card = within(ingredientCard())
    await user.click(card.getByRole('button', { name: 'Edit price' }))
    await user.click(screen.getByLabelText(/enter usable quantity/i))
    await user.type(screen.getByLabelText('Usable amount'), '4')
    await user.type(screen.getByLabelText('Yield source or explanation'), 'Counted four usable leaves.')
    await user.click(screen.getByRole('button', { name: 'Save price' }))
    unmount()
    render(<IngredientsPage/>)
    await user.type(screen.getByLabelText('Search ingredients'), 'SEA TEST LEAVES')
    await user.selectOptions(screen.getByLabelText('Price filter'), 'priced')
    await user.click(within(ingredientCard()).getByText('$5.00 / package'))
    expect(within(ingredientCard()).getByText('$1.25 / each')).toBeVisible()
    expect(within(ingredientCard()).getByText('Market')).toBeVisible()
    expect(within(ingredientCard()).getByText('Preferred when tied')).toBeVisible()
    await user.selectOptions(screen.getByLabelText('Price filter'), 'unpriced')
    expect(screen.getByText('No ingredients match these filters.')).toBeVisible()
  })

  it('filters to ingredients in the current My Recipes collection', async () => {
    const garlic = libraryIngredients.find(({ id }) => id === 'ingredient-garlic')!
    const input: PersonalRecipeInput = {
      personalRecipeId: '77777777-7777-4777-8777-777777777777', revision: 1, title: 'Fixture recipe', description: 'A simple garlic recipe.',
      sourceUrl: null, notes: '', storageNotes: '', emoji: '🍽️', servings: 2, activeMinutes: 5, totalMinutes: 10,
      mealRoles: ['dinner'], ingredients: [{ ingredientId: garlic.id, variantId: garlic.variants[0].id, amount: 2, unit: 'clove', optional: false }],
      authorshipConfirmed: true, authorshipStatement: 'Household recipe for a test.', freshUseReviewed: true,
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const recipe = buildPersonalRecipeRevision(input, libraryIngredients)
    window.localStorage.setItem(PERSONAL_RECIPE_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, customIngredients: [], recipes: [
      { personalRecipeId: input.personalRecipeId, activeRevisionId: recipe.identity.revisionId, revisions: [{ input, recipe }] },
    ] }))
    const user = userEvent.setup()
    render(<IngredientsPage/>)
    await user.click(screen.getByLabelText('Used in My Recipes'))
    expect(screen.getByText('1 ingredient found')).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Garlic' })).toBeVisible()
  })
})
