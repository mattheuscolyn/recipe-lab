import type { UnitCode } from './catalog'
export function normalizedName(value: string): string
export function parseIngredientLine(originalText: string): {
  name: string
  optional: boolean
  toTaste: boolean
  quantity: { amount: number; unit: UnitCode; approximate: boolean } | null
}
