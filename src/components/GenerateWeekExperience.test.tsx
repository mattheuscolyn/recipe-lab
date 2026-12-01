import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { GenerateWeekExperience } from './GenerateWeekExperience'
import { canonicalIngredients } from '../data/pilotCatalog'
import { emptyPersonalRecipeLibrary, savePersonalRecipeRevision } from '../domain/personalRecipesV3'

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
})
