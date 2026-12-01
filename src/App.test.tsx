import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import App from './App'

beforeEach(() => window.localStorage.clear())

describe('private workspace', () => {
  it('opens an empty My Recipes and offers only personal recipe creation', async () => {
    const user = userEvent.setup()
    render(<App />)
    expect(screen.getByRole('heading', { name: 'My Recipes' })).toBeInTheDocument()
    expect(screen.queryByText(/imported recipe archive/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Discover' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add recipe' }))
    expect(screen.getByLabelText('Recipe source URL')).toBeInTheDocument()
    expect(screen.getByLabelText('Upload a photo')).toBeInTheDocument()
  })

  it('can start a planner and grocery workflow from the empty library', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByRole('button', { name: 'Plan' }))
    expect(screen.getByRole('button', { name: 'Generate my week' })).toBeInTheDocument()
    expect(screen.queryByText(/synthetic demo/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Grocery' }))
    expect(screen.getByText(/save a week from plan/i)).toBeInTheDocument()
  })
})
