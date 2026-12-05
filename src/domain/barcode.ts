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
  packageSize: z.object({ amount: z.number().positive().finite(), unit: unitCodeSchema }).nullish(),
  source: z.enum(['manual', 'open-food-facts']),
})
export const PRODUCT_METADATA_KEY = 'recipe-lab.pantry-products.v1'
export const productMetadataSchema = z.object({
  version: z.literal(1),
  products: z.record(z.string().regex(/^\d{8,14}$/), productSchema),
  lotBarcodes: z.record(z.string(), z.string().regex(/^\d{8,14}$/)),
})
export type PantryProduct = z.infer<typeof productSchema>
export function externalLookupEnabled() {
  return import.meta.env.VITE_OPEN_FOOD_FACTS_LOOKUP === 'true'
}

export async function lookupProduct(code: string, signal: AbortSignal) {
  if (!externalLookupEnabled()) throw new Error('External lookup is off.')
  if (!normalizeBarcode(code)) throw new Error('Invalid barcode.')
  const { getAccountClient } = await import('../cloud/supabase')
  const { data, error } = await getAccountClient().functions.invoke('household-barcode', {
    body: { barcode: code }, signal,
  })
  if (error) {
    const status = error.context?.status
    if (status === 404) return null
    if (status === 429) throw new Error('Lookup limit reached.')
    throw new Error('Lookup unavailable.')
  }
  return z.object({packageSize: productSchema.shape.packageSize.catch(undefined), name: z.string().trim().min(1).max(200)}).parse(data)
}
