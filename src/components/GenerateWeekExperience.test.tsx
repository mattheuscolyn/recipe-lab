import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { GenerateWeekExperience } from './GenerateWeekExperience'
import { canonicalIngredients } from '../data/pilotCatalog'
import { emptyPersonalRecipeLibrary, PERSONAL_RECIPE_STORAGE_KEY, savePersonalRecipeRevision } from '../domain/personalRecipesV3'

describe('Generate Week interactive preview', () => {
  it('shows an honest incomplete real-catalog result without fabricating approvals', async () => {
    const user = userEvent.setup()
    render(<GenerateWeekExperience weekStart="2027-06-07" timeZone="America/Los_Angeles" pantry={[]} onWeekChange={() => undefined}/>)
    expect(screen.getByText(/0 curated recipes available/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Generate my week' }))
    expect(await screen.findByLabelText('Generated draft summary')).toHaveTextContent('0/7')
    expect(screen.getByText('Meal plan incomplete')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /7 meals need a decision/i })).toBeInTheDocument()
  })

  it('exposes an explicit curated recipe path with explicit fresh-use boundaries', async () => {
    const user = userEvent.setup()
    render(<GenerateWeekExperience weekStart="2027-06-07" timeZone="America/Los_Angeles" pantry={[]} onWeekChange={() => undefined}/>)
    await user.click(screen.getByRole('button', { name: /Add recipe/i }))
    expect(screen.getByRole('heading', { name: 'Add a personal recipe' })).toBeInTheDocument()
    expect(screen.getByText(/Storage notes remain notes until separately safety-reviewed/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save recipe' })).toBeDisabled()
    expect(screen.getByLabelText(/I reviewed the source, portions, time, selected ingredients/i)).not.toBeChecked()
    expect(screen.getByLabelText('Search ingredient 1')).toBeInTheDocument()
    expect(screen.getByLabelText(/Recipe source URL/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Include in my active planning collection')).toBeChecked()
    expect(screen.getByLabelText('Upload a photo')).toBeInTheDocument()
  })

  it('browses immutable personal history and opens edits as a new revision', async () => {
    const ingredient = canonicalIngredients[0]
    savePersonalRecipeRevision(window.localStorage, emptyPersonalRecipeLibrary(), {
      personalRecipeId: '90000000-0000-4000-8000-000000000099', revision: 1, title: 'Our Test Tacos', description: 'A household taco dinner for lifecycle testing.', sourceUrl: null, notes: '', storageNotes: '', emoji: '🌮', servings: 2, activeMinutes: 20, totalMinutes: 30, mealRoles: ['dinner'], ingredients: [{ ingredientId: ingredient.id, variantId: ingredient.variants[0].id, amount: 2, unit: ingredient.baseUnit, optional: false }], authorshipConfirmed: true, authorshipStatement: 'I wrote this household recipe and can use it privately.', freshUseReviewed: true, createdAt: '2026-11-22T12:00:00.000Z', updatedAt: '2026-11-22T12:00:00.000Z',
    }, canonicalIngredients)
    try {
      const user = userEvent.setup()
      render(<GenerateWeekExperience weekStart="2027-06-07" timeZone="America/Los_Angeles" pantry={[]} onWeekChange={() => undefined}/>)
      expect(screen.getByText('Our Test Tacos')).toBeInTheDocument()
      await user.click(screen.getByText('History'))
      expect(screen.getByText(/r1 · Our Test Tacos/)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Edit' }))
      expect(screen.getByRole('heading', { name: 'Edit personal recipe' })).toBeInTheDocument()
      expect(screen.getByDisplayValue('Our Test Tacos')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save new revision' })).toBeEnabled()
    } finally { window.localStorage.removeItem(PERSONAL_RECIPE_STORAGE_KEY) }
  })

})
