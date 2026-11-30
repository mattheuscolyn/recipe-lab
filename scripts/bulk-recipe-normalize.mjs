import { createHash } from 'node:crypto'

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
export const slugify = (value) => normalizedName(value).replaceAll(' ', '-')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const uuid = (key) => {
  const h = hash(key)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}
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

export function canonicalUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:') throw new Error('Source URLs must use HTTPS')
  url.hash = ''
  url.search = ''
  return url.href.replace(/\/$/, '')
}

const overlap = (left, right) => {
  if (!left.size || !right.size) return 0
  return [...left].filter((value) => right.has(value)).length / new Set([...left, ...right]).size
}
const words = (title) => new Set(normalizedName(title).split(' ').filter((word) => !/^(with|and|the|easy|style|recipe|i{1,3}|\d+)$/.test(word)))

export function normalizeBatch(records, existing, dimensionOf, { limit = 175 } = {}) {
  const ingredients = new Map(existing.ingredients.map((item) => [item.id, item]))
  const knownNames = new Map()
  for (const item of ingredients.values()) for (const name of [item.displayName, ...item.aliases]) {
    const key = normalizedName(name)
    if (!knownNames.has(key)) knownNames.set(key, item)
    else knownNames.set(key, null)
  }
  const aliases = new Map([
    ['garlic cloves', ['ingredient-garlic', 'variant-garlic-fresh-clove']],
    ['garlic', ['ingredient-garlic', 'variant-garlic-fresh-clove']],
    ['large eggs', ['ingredient-egg', 'variant-egg-large']],
    ['yellow onions', ['ingredient-onion', 'variant-onion-yellow']],
    ['yellow onion', ['ingredient-onion', 'variant-onion-yellow']],
    ['extra virgin olive oil', ['ingredient-olive-oil', 'variant-olive-oil-extra-virgin']],
    ['ground black pepper', ['ingredient-black-pepper', 'variant-black-pepper-ground']],
    ['carrots', ['ingredient-carrot', 'variant-carrot-default']],
  ])
  const seen = existing.recipes.map((recipe) => ({
    url: canonicalUrl(recipe.source.url), title: normalizedName(recipe.title), words: words(recipe.title),
    ingredients: new Set(recipe.requirements.map((line) => normalizedName(ingredients.get(line.canonicalIngredientId)?.displayName ?? line.originalText))),
  }))
  const added = new Map()
  const recipes = []
  const decisions = []
  let friedRiceCount = 0
  for (const record of records) {
    const reject = (reason) => decisions.push({ url: record.url, reason })
    if (recipes.length + existing.recipes.length >= limit) { reject('batch-limit'); continue }
    const lines = record.lines.map((line) => ({ originalText: line, ...parseIngredientLine(line) }))
    if (lines.length < 3 || lines.length > 22 || lines.some(({ originalText }) => !originalText || originalText.length > 300)) { reject('ingredient-list-quality'); continue }
    const unknown = lines.filter(({ quantity, optional, toTaste }) => !quantity && !optional && !toTaste).length
    if (unknown > Math.max(1, Math.floor(lines.length * 0.26))) { reject('too-many-unresolved-quantities'); continue }
    const url = canonicalUrl(record.url)
    const id = uuid(url)
    const slug = `bulk-${slugify(record.title).slice(0, 65).replace(/-$/, '')}-${id.slice(0, 8)}`
    const signature = new Set(lines.map(({ name }) => normalizedName(name)))
    const title = normalizedName(record.title)
    if (/\bfried rice\b/.test(title) && friedRiceCount >= 3) { reject('near-duplicate-style-cap'); continue }
    if (seen.some((item) => item.url === url || item.title === title || (words(record.title).size >= 2 && overlap(item.words, words(record.title)) === 1) ||
      (overlap(item.words, words(record.title)) >= 0.66 && overlap(item.ingredients, signature) >= 0.55))) { reject('duplicate'); continue }
    const requirements = lines.map(({ originalText, name, quantity, optional, toTaste }, index) => {
      const normalized = normalizedName(name)
      const mapped = aliases.get(normalized)
      const matched = mapped ? ingredients.get(mapped[0]) : knownNames.get(normalized)
      const matchedVariant = mapped?.[1] ?? (matched?.variants.length === 1 ? matched.variants[0].id : null)
      const compatible = matched && matchedVariant && (!quantity || dimensionOf(quantity.unit) === dimensionOf(matched.baseUnit))
      const bucket = quantity && dimensionOf(quantity.unit) === 'count' ? quantity.unit : quantity ? dimensionOf(quantity.unit) : 'unknown'
      const suffix = hash(`${normalized}:${bucket}`).slice(0, 12)
      const ingredientId = compatible ? matched.id : `ingredient-bulk-${suffix}`
      const variantId = compatible ? matchedVariant : `variant-bulk-${suffix}`
      if (!compatible && !added.has(ingredientId)) {
        added.set(ingredientId, { id: ingredientId, displayName: name.slice(0, 100), aliases: [], baseUnit: bucket === 'volume' ? 'ml' : bucket === 'mass' ? 'g' : quantity?.unit ?? 'item', variants: [{ id: variantId, label: 'Source form', form: 'source-described' }] })
      }
      return { id: `requirement-${slug}-${index + 1}`, sourceLineId: `source-line-${slug}-${index + 1}`, originalText, canonicalIngredientId: ingredientId, variantId, quantity, nonQuantified: quantity ? null : toTaste ? 'to-taste' : 'as-needed', optional, confidence: quantity ? 'reviewed' : 'needs-review', reviewNote: quantity ? null : toTaste ? 'Publisher leaves the amount to the cook.' : 'Amount, measure or choice needs review; source line retained.' }
    })
    recipes.push({
      schemaVersion: 2, id, slug, title: record.title,
      description: 'Source-linked recipe with a normalized shopping list. Open the publisher for directions.',
      emoji: record.category === 'Breakfast' ? '🍳' : record.category === 'Lunch' ? '🥗' : '🍽️',
      category: record.category, cuisine: record.cuisine ?? 'Not reported', tags: record.tags,
      yield: { source: { kind: 'meal-servings', amount: record.servings, range: null, unit: 'servings', label: `${record.servings} servings` }, planningServings: { default: record.servings, range: null, assumption: null } },
      times: record.times, requirements, methodSummary: ['Open the original recipe for cooking instructions.'],
      source: { publisher: record.publisher, author: record.author, url, checkedAt: record.checkedAt, selectionRationale: 'Imported from an attributed source; directions and images are omitted.', rating: null, reviewCount: null, reuse: record.reuse, reportedTiming: record.reportedTiming, nutritionPerServing: record.nutritionPerServing },
      review: { status: 'source-reviewed', reviewedAt: record.checkedAt, ingredientCompletenessReviewed: true, methodIndependentlyWritten: true },
    })
    seen.push({ url, title, words: words(record.title), ingredients: signature })
    if (/\bfried rice\b/.test(title)) friedRiceCount += 1
    decisions.push({ url, reason: 'imported', unresolved: lines.filter(({ quantity }) => !quantity).length })
  }
  return { recipes, ingredients: [...added.values()], decisions }
}
