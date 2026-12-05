import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '../App'
import { normalizeBarcode } from '../domain/barcode'
import { loadWeeklyOperations, WEEKLY_OPERATIONS_KEY } from '../domain/weeklyOperations'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../cloud/supabase', () => ({ getAccountClient: () => ({ functions: { invoke } }) }))
beforeEach(() => { localStorage.clear(); invoke.mockReset() })
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('recognizes equivalent UPC and EAN codes and rejects invalid checksums', () => {
  expect(normalizeBarcode('036000291452')).toBe('0036000291452')
  expect(normalizeBarcode('0036000291452')).toBe('0036000291452')
  expect(normalizeBarcode('036000291453')).toBeNull()
})

it.each(['found', 'unknown', 'offline', 'limited', 'disabled'])('reviews and persists two distinct lots after a %s lookup', async mode => {
  vi.stubEnv('VITE_OPEN_FOOD_FACTS_LOOKUP', mode === 'disabled' ? '' : 'true')
  invoke.mockImplementation(async () => mode === 'found' ? { data: {name: 'Garlic pack'} }
    : {error: {context: {status: mode === 'unknown' ? 404 : mode === 'limited' ? 429 : 503}}})
  const app = render(<App/>)
  click('Pantry')
  click('Scan barcode')
  enter('Barcode', '036000291452')
  click('Look up barcode')
  await waitFor(() => expect(screen.getByLabelText('Product name')).toBeEnabled())
  expect(screen.getByLabelText('Product name')).toHaveValue(mode === 'found' ? 'Garlic pack' : '')
  if (mode === 'disabled') expect(screen.getByText(/^External lookup is off/)).toBeVisible()
  if (mode === 'limited') expect(screen.getByText(/^Lookup limit reached/)).toBeVisible()
  enter('Product name', 'Farm garlic')
  enter('Search pantry ingredients', 'Garlic')
  fireEvent.click(screen.getAllByRole('button', { name: /^Garlic /i })[0])
  enter('Pantry quantity', '2')
  enter('Best-by date', '2027-01-01')
  fireEvent.click(screen.getByLabelText('Scan another after saving'))
  click('Add to pantry')
  enter('Barcode', '0036000291452')
  click('Look up barcode')
  expect(screen.getByLabelText('Product name')).toHaveValue('Farm garlic')
  expect(screen.getByLabelText('Pantry quantity')).toHaveValue(null)
  enter('Pantry quantity', '1')
  enter('Best-by date', '2027-02-02')
  fireEvent.click(screen.getByLabelText('Scan another after saving'))
  click('Add to pantry')
  const data = loadWeeklyOperations(localStorage)
  expect(data.pantry?.map(lot => [lot.quantity, lot.bestBy])).toEqual([[2, '2027-01-01'], [1, '2027-02-02']])
  expect(new Set(data.pantry?.map(lot => lot.id)).size).toBe(2)
  expect(Object.keys(data.products ?? {})).toEqual(['0036000291452'])
  // A pre-scanner client edits a quantity through its ordinary v1 representation.
  const legacy = JSON.parse(localStorage.getItem(WEEKLY_OPERATIONS_KEY)!)
  expect(legacy.products).toBeUndefined()
  expect(legacy.pantry[0].barcode).toBeUndefined()
  legacy.pantry[0].quantity = 1.5
  localStorage.setItem(WEEKLY_OPERATIONS_KEY, JSON.stringify(legacy))
  app.unmount()
  render(<App/>)
  click('Pantry')
  expect(screen.getAllByRole('heading', { name: 'Farm garlic' })).toHaveLength(2)
  expect(loadWeeklyOperations(localStorage).pantry?.[0].quantity).toBe(1.5)
  click('Scan barcode')
  enter('Barcode', '036000291452')
  click('Look up barcode')
  expect(screen.getByLabelText('Product name')).toHaveValue('Farm garlic')
  expect(invoke).toHaveBeenCalledTimes(mode === 'disabled' ? 0 : 1)
})
