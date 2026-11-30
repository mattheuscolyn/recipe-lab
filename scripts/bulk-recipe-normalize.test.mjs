import { describe, expect, it } from 'vitest'
import { canonicalUrl, normalizeBatch, parseIngredientLine } from './bulk-recipe-normalize.mjs'

describe('bulk recipe import', () => {
  it('uses explicit measurements and holds ranges, alternatives, and unsupported measures for review', () => {
    expect(parseIngredientLine('15 mL (1 tbsp) olive oil').quantity).toEqual({ amount: 15, unit: 'ml', approximate: false })
    expect(parseIngredientLine('1½ a cup of milk').quantity).toEqual({ amount: 1.5, unit: 'cup', approximate: false })
    expect(parseIngredientLine('2 boneless skinless chicken breasts').quantity?.unit).toBe('item')
    for (const line of ['2–4 onions', '1 bunch leeks', '1 cup butter or oil', '¼ tsp stock or water']) {
      expect(parseIngredientLine(line).quantity).toBeNull()
    }
    expect(parseIngredientLine('Salt to taste')).toMatchObject({ quantity: null, toTaste: true })
    expect(canonicalUrl('https://example.com/soup/?tracking=xyz#top')).toBe('https://example.com/soup')
  })

  it('deduplicates at the source and dish level and keeps ingredient dimensions separate', () => {
    const row = { url: 'https://example.com/soup', title: 'Tomato Soup', lines: ['2 tomatoes', '1 cup parsley', '100 g parsley'], category: 'Dinner' }
    const candidates = [row, { ...row, url: 'https://example.com/soup?x=1' }, { ...row, title: 'Easy Tomato Soup', url: 'https://example.com/another' }]
    const batch = normalizeBatch(candidates, { recipes: [], ingredients: [] }, (unit) => ({ g: 'mass', item: 'count', cup: 'volume' })[unit])
    expect(batch.recipes).toHaveLength(1)
    expect(batch.decisions.map(({ reason }) => reason)).toEqual(['imported', 'duplicate', 'duplicate'])
    expect(batch.ingredients.map(({ baseUnit }) => baseUnit)).toEqual(['item', 'ml', 'g'])
  })
})
