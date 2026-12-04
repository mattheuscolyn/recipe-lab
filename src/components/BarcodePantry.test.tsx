import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '../App'
import { normalizeBarcode } from '../domain/barcode'
import { loadWeeklyOperations } from '../domain/weeklyOperations'

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('recognizes equivalent UPC and EAN codes and rejects invalid checksums', () => {
  expect(normalizeBarcode('036000291452')).toBe('0036000291452')
  expect(normalizeBarcode('0036000291452')).toBe('0036000291452')
  expect(normalizeBarcode('036000291453')).toBeNull()
})

it.each(['found', 'unknown', 'offline'])('reviews and persists two distinct lots after a %s lookup', async mode => {
  const lookup = vi.fn(async () => {
    if (mode === 'offline') throw new Error('offline')
    return mode === 'found' ? Response.json({ product: { product_name: 'Garlic pack' } }) : new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', lookup)
  render(<App/>)
  click('Pantry')
  click('Scan barcode')
  enter('Barcode', '036000291452')
  click('Look up barcode')
  await waitFor(() => expect(screen.getByLabelText('Product name')).toBeEnabled())
  expect(screen.getByLabelText('Product name')).toHaveValue(mode === 'found' ? 'Garlic pack' : '')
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
  expect(lookup).toHaveBeenCalledTimes(1)
})
