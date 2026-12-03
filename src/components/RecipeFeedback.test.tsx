import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readRecipeFeedback, writeRecipeFeedback, type RecipeFeedback } from '../cloud/recipeFeedback'
import { RecipeFeedbackPanel } from './RecipeFeedback'

vi.mock('../cloud/recipeFeedback')
vi.mock('../cloud/storage', () => ({ activeCloudAccount: () => ({ user: 'first' }) }))

const fixture: RecipeFeedback = {
  shared: true, actor: 'first',
  people: [
    { id: 'first', name: 'First', stars: 5, version: 'first-rating-version' },
    { id: 'second', name: 'Second', stars: 4, version: null },
  ],
  notes: [
    { id: 'first-note', authorId: 'first', author: 'First', body: 'First account note', createdAt: null, updatedAt: null, version: 'first-note-version' },
    { id: 'second-note', authorId: 'second', author: 'Second', body: 'Second account note', createdAt: null, updatedAt: null, version: null },
  ],
}

async function openFeedback() {
  render(<RecipeFeedbackPanel recipeId="local-recipe"/>)
  const panel = screen.getByText('Recipe notes and ratings').closest('details')!
  panel.open = true
  fireEvent(panel, new Event('toggle'))
  await screen.findByRole('list', { name: 'Recipe ratings' })
}

describe('recipe feedback', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(readRecipeFeedback).mockResolvedValue(fixture)
  })

  it('shows named ratings and both notes with controls for only the signed-in author', async () => {
    await openFeedback()
    expect(screen.getByText(/^Signed in as/)).toHaveTextContent('First')
    expect(screen.getByRole('img', { name: '5 out of 5 stars' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '4 out of 5 stars' })).toBeInTheDocument()
    const notes = screen.getByRole('list', { name: 'Recipe notes' })
    expect(within(notes).getByText('Second account note')).toBeInTheDocument()
    expect(within(notes).getByText('First account note')).toBeInTheDocument()
    expect(within(notes).getAllByRole('button', { name: 'Edit note' })).toHaveLength(1)
    expect(within(notes).getAllByRole('button', { name: 'Delete note' })).toHaveLength(1)
  })

  it('clears only the signed-in rating and preserves the peer rating', async () => {
    await openFeedback()
    vi.mocked(readRecipeFeedback).mockResolvedValue({
      ...fixture, people: [{ ...fixture.people[0], stars: null }, fixture.people[1]],
    })
    await userEvent.click(screen.getByRole('button', { name: 'Clear rating' }))
    expect(writeRecipeFeedback).toHaveBeenCalledWith('local-recipe', { action: 'rating', expected: 'first-rating-version', stars: null })
    expect(await screen.findByText('Rating cleared.')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '4 out of 5 stars' })).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Recipe ratings' })).getByText(/Not rated/)).toBeInTheDocument()
  })
})
