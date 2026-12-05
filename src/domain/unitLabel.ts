import type { LocalPrice } from './basketPricing'
const unitNames: Partial<Record<LocalPrice['unit'], string>> = { oz_mass: 'oz (weight)', fl_oz: 'fl oz', item: 'each' }
export const unitLabel = (unit: LocalPrice['unit']) => unitNames[unit] ?? unit
