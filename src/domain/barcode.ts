import { unitCodeSchema } from './catalog'
import { z } from 'zod'

export function normalizeBarcode(value: string) {
  const code = value.trim()
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return null
  const checksum = [...code].reverse().reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0)
  if (checksum % 10) return null
  return code.length === 12 ? '0' + code : code
}

export const productSchema = z.object({
  name: z.string().trim().min(1).max(200),
  ingredientId: z.string(),
  variantId: z.string(),
  packageSize: z.object({ amount: z.number().positive().finite(), unit: unitCodeSchema }).optional(),
  source: z.enum(['manual', 'open-food-facts']),
})
export const PRODUCT_METADATA_KEY = 'recipe-lab.pantry-products.v1'
export const productMetadataSchema = z.object({
  version: z.literal(1),
  products: z.record(z.string().regex(/^\d{8,14}$/), productSchema),
  lotBarcodes: z.record(z.string(), z.string().regex(/^\d{8,14}$/)),
})
export type PantryProduct = z.infer<typeof productSchema>
const responseSchema = z.object({ product: z.object({ product_name: z.string().trim().min(1) }) })
const requests: number[] = []

export function externalLookupEnabled() {
  return import.meta.env.VITE_OPEN_FOOD_FACTS_LOOKUP === 'true'
}

export async function lookupProduct(code: string, signal: AbortSignal) {
  if (!externalLookupEnabled()) throw new Error('External lookup is off.')
  if (!normalizeBarcode(code)) throw new Error('Invalid barcode.')
  const now = Date.now()
  while (requests.length && requests[0] <= now - 60_000) requests.shift()
  if (requests.length >= 15) throw new Error('Lookup limit reached.')
  requests.push(now)
  const url = new URL('https://world.openfoodfacts.org/api/v3.6/product/' + code + '.json')
  url.searchParams.set('fields', 'product_name')
  url.searchParams.set('User-Agent', 'RecipeLab/0.3 (https://github.com/mattheuscolyn/recipe-lab)')
  const result = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal })
  if (result.status === 404) return null
  if (!result.ok) throw new Error('Lookup unavailable.')
  const data = responseSchema.safeParse(await result.json())
  return data.success ? data.data.product.product_name.slice(0, 200) : null
}
