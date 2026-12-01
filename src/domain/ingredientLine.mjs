const fractions = { '¼': '1/4', '½': '1/2', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' }
const units = {
  teaspoon: 'tsp', teaspoons: 'tsp', tsp: 'tsp', tablespoon: 'tbsp', tablespoons: 'tbsp', tbsp: 'tbsp',
  cup: 'cup', cups: 'cup', ml: 'ml', milliliter: 'ml', milliliters: 'ml', l: 'l', liter: 'l', liters: 'l',
  g: 'g', gram: 'g', grams: 'g', kg: 'kg', oz: 'oz_mass', ounce: 'oz_mass', ounces: 'oz_mass',
  lb: 'lb', pound: 'lb', pounds: 'lb', 'fl oz': 'fl_oz', clove: 'clove', cloves: 'clove',
  head: 'head', heads: 'head', can: 'can', cans: 'can', pinch: 'pinch', pinches: 'pinch',
}
const counted = /^(?:(?:small|medium|large|big|whole|ripe|fresh|dried|red|green|white|yellow|bell|cubed|boneless|skinless|lean|flour|corn) |, )*(?:onions?|shallots?|scallions?|carrots?|potatoes?|tomato(?:es)?|eggs?|lemons?|limes?|oranges?|peppers?|chill?ies|chiles?|cucumbers?|avocados?|apples?|bananas?|zucchini|tortillas?|bay leaves|bay leaf|chicken (?:breasts?|thighs?|fillets?|drumsticks?)|salmon fillets?|celery (?:stalks?|ribs?))\b/i
export const normalizedName = (value) => value.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const measurement = new RegExp(`^(?:about |approximately |~)?(\\d+ \\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:\\.\\d+)?)\\s*(?:a |an )?(?:((?:${Object.keys(units).sort((a, b) => b.length - a.length).join('|')}))\\b\\.?\\s*)?`, 'i')

export function parseIngredientLine(originalText) {
  const clean = originalText.trim().replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g, (match, index, whole) => (index > 0 && /\d/.test(whole[index - 1]) ? ' ' : '') + fractions[match])
  const match = clean.match(measurement)
  const optional = /\boptional\b/i.test(clean)
  const toTaste = /\b(to taste|as needed|for serving|to garnish)\b/i.test(clean) || /^(salt|pepper|ground (black|white) pepper|salt and pepper)$/i.test(clean)
  const removeParallelMeasure = (text) => text.replace(/^\(\s*[\d./ ]+\s*(?:cups?|tsp|tbsp|teaspoons?|tablespoons?|oz|lb|g|mL)\s*\)\s*/i, '')
  const tail = match ? removeParallelMeasure(clean.slice(match[0].length).trim()).replace(/^of\s+/i, '') : clean
  const hasChoice = /\sor\s|\s(?:to|[-–—])\s*\d|^[-–—]|^to\s+\d|^\s*(?:x|×)\s*\d/i.test(tail)
  const number = match?.[1].split(' ').reduce((sum, token) => {
    const [n, d] = token.split('/').map(Number)
    return sum + (d === undefined ? n : n / d)
  }, 0)
  const unit = units[match?.[2]?.toLowerCase()] ?? (counted.test(tail) ? 'item' : null)
  const supported = match && Number.isFinite(number) && number > 0 && unit && !hasChoice && Boolean(tail)
  const name = (tail || clean).replace(/^of\s+/i, '').replace(/[, ]+(?:to taste|as needed|for serving|optional)\b.*$/i, '').replace(/\s*\(optional\)$/i, '').trim()
  return { name: name || clean, optional, toTaste, quantity: supported ? { amount: number, unit, approximate: /^(about|approximately|~)/i.test(clean) } : null }
}

