import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountApp } from './AccountApp'
import { loadSupabaseClient } from './supabase'

vi.mock('./supabase', async (importOriginal) => ({
  ...await importOriginal<typeof import('./supabase')>(),
  loadSupabaseClient: vi.fn(),
}))

beforeEach(() => vi.clearAllMocks())

function fakeClient(signedIn: boolean) {
  const rpc = vi.fn(async () => ({ data: false, error: null }))
  const auth = {
    onAuthStateChange: (callback: (event: string, session: unknown) => void) => {
      callback('INITIAL_SESSION', signedIn ? { user: { id: 'fixture', email: 'fixture@example.test' } } : null)
      return { data: { subscription: { unsubscribe: vi.fn() } } }
    },
    getSession: async () => ({ error: null }),
    signInWithOtp: vi.fn(async () => ({ error: null })),
  }
  vi.mocked(loadSupabaseClient).mockResolvedValue({ auth, rpc } as unknown as Awaited<ReturnType<typeof loadSupabaseClient>>)
  return rpc
}

describe('private account gate', () => {
  it('renders login alone for signed-out visitors', async () => {
    const rpc = fakeClient(false)
    render(<AccountApp/>)
    expect(await screen.findByRole('heading', { name: 'Sign in to Recipe Lab' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('explains how to finish email sign-in while keeping the workspace closed', async () => {
    const rpc = fakeClient(false)
    const user = userEvent.setup()
    render(<AccountApp/>)
    await user.type(await screen.findByLabelText('Email address'), 'fixture@example.test')
    await user.click(screen.getByRole('button', { name: 'Email me a sign-in link' }))
    expect(await screen.findByText('Check your email for the sign-in link.')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Open the link in the browser where you requested it.')
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('does not fetch workspace data for an authenticated account that is not approved', async () => {
    const rpc = fakeClient(true)
    render(<AccountApp/>)
    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(rpc.mock.calls).toEqual([['recipe_lab_access']])
  })
})
