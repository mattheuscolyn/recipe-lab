import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'
import { canonicalUrl, normalizeBatch } from './bulk-recipe-normalize.mjs'

const [canadaCache, wikiCache, checkedAt, mode = '--check'] = process.argv.slice(2)
if (!canadaCache || !wikiCache || !/^\d{4}-\d\d-\d\d$/.test(checkedAt ?? '') || !['--check', '--write'].includes(mode)) {
  throw new Error('Usage: node scripts/import-recipe-batch.mjs <food-guide-cache> <wikibooks-cache> <YYYY-MM-DD> [--check|--write]')
}
const readJSON = async (base, file) => JSON.parse(await readFile(join(base, file), 'utf8'))
const tidy = (text) => text?.replace(/\s+/g, ' ').trim() ?? ''
const excluded = /\b(with permission|all rights reserved|fair use|adapted from|reprinted from|recipe (?:developed|provided|contributed) by|recipe courtesy|copyright violation)\b/i
const canadaTerms = 'https://www.canada.ca/en/transparency/terms.html'
const wikiTerms = 'https://en.wikibooks.org/wiki/Wikibooks:Copyrights'
const wikiLicense = 'https://creativecommons.org/licenses/by-sa/4.0/'
const rejects = []
const candidates = []

for (const entry of await readJSON(canadaCache, 'index.json')) {
  const url = new URL(entry.path, 'https://www.canada.ca').href
  const reject = (reason) => rejects.push({ url, reason })
  const tags = entry.tags
  const breakfast = tags.includes('meal__breakfast')
  const mainMeal = tags.includes('meal__lunch_dinner')
  if (!breakfast && !mainMeal) { reject('outside-meal-collection'); continue }
  const html = await readFile(join(canadaCache, entry.slug.replaceAll('/', '--') + '.html'), 'utf8')
  const { window } = new JSDOM(html)
  try {
    const { document } = window
    const body = tidy(document.querySelector('main')?.textContent)
    if (excluded.test(body) || /©|third.party copyright/i.test(body)) { reject('third-party-origin-or-rights'); continue }
    if (document.querySelector('link[rel=canonical]')?.getAttribute('href') !== url) { reject('canonical-source-mismatch'); continue }
    const title = tidy(document.querySelector('h1')?.textContent)
    const stat = (label) => {
      const element = [...document.querySelectorAll('strong')].find((node) => tidy(node.textContent).toLowerCase() === label)
      return tidy(element?.nextElementSibling?.nextSibling?.textContent)
    }
    const servings = stat('servings')
    const prep = stat('prep time').match(/^(\d+) min(?:utes?)?$/i)
    const cookText = stat('cook time')
    const cook = cookText.match(/^(\d+) min(?:utes?)?$/i)
    const noCook = tags.includes('collection__no_cook')
    if (!title || title.length > 120 || !/^\d{1,2}$/.test(servings) || Number(servings) < 2 || Number(servings) > 12 || !prep || (!cook && !noCook) || (cookText && !cook && !/^(?:n\/a|none|not applicable|-|—)$/i.test(cookText))) {
      reject('ambiguous-yield-or-time'); continue
    }
    const prepMinutes = Number(prep[1])
    const cookMinutes = cook ? Number(cook[1]) : 0
    if (prepMinutes + cookMinutes < 1 || prepMinutes + cookMinutes > 120) { reject('outside-time-scope'); continue }
    const ingredientsHeading = [...document.querySelectorAll('h2')].find((node) => tidy(node.textContent) === 'Ingredients')
    const lines = []
    for (let node = ingredientsHeading?.nextElementSibling; node && !/^H[1-4]$/.test(node.tagName); node = node.nextElementSibling) {
      if (node.tagName === 'UL') lines.push(...[...node.querySelectorAll(':scope > li')].map((item) => tidy(item.textContent)))
    }
    if (!ingredientsHeading) { reject('ingredients-missing'); continue }
    const category = breakfast && !mainMeal ? 'Breakfast' : /\b(salad|sandwich|wrap|sandwiches|toast)\b/i.test(title) ? 'Lunch' : 'Dinner'
    candidates.push({
      url, title, lines, servings: Number(servings), times: { prepMinutes, cookMinutes, totalMinutes: prepMinutes + cookMinutes },
      category, tags: [category, ...(tags.includes('collection__vegetarian') ? ['Vegetarian'] : []), ...(noCook ? ['No cook'] : [])],
      publisher: 'Health Canada', author: null, checkedAt,
      reuse: { policy: 'canada-noncommercial', termsUrl: canadaTerms, snapshotUrl: url },
    })
  } finally { window.close() }
}

for (const { filename, recipe_data: recipe } of await readJSON(wikiCache, 'candidates.json')) {
  const url = canonicalUrl(recipe.url)
  const reject = (reason) => rejects.push({ url, reason })
  if (!/^https:\/\/en\.wikibooks\.org\/wiki\/Cookbook:[^/]+$/.test(url)) { reject('not-original-wiki-recipe'); continue }
  const html = await readFile(join(wikiCache, filename.split('/').at(-1)), 'utf8')
  const revision = html.match(/"wgRevisionId":(\d+)/)?.[1]
  const { window } = new JSDOM(html)
  try {
    const { document } = window
    const content = document.querySelector('.mw-parser-output')
    const canonical = document.querySelector('link[rel=canonical]')?.getAttribute('href')
    const license = document.querySelector('footer a[href*="creativecommons.org/licenses/by-sa/4.0"]')
    const body = tidy(content?.textContent)
    if (!revision || !canonical || canonicalUrl(canonical) !== url || !license || !content) { reject('revision-or-license-unverified'); continue }
    if (excluded.test(body) || content.querySelector('a.external, .ambox, .ombox, .tmbox')) { reject('third-party-origin-or-rights'); continue }
    const title = tidy(recipe.title)
    const servingLabel = tidy(recipe.infobox.servings)
    const servings = Number(servingLabel.match(/^(?:serves\s+)?(\d+)(?:\s+(?:servings?|people|portions?))?$/i)?.[1])
    const time = tidy(recipe.infobox.time)
    const splitTime = time.match(/^prep(?:aration)?:\s*(\d+)\s*min(?:ute)?s?\s*(?:cook(?:ing)?|bak(?:e|ing)):\s*(\d+)\s*min(?:ute)?s?$/i)
    const totalMinutes = [...time.matchAll(/(\d+)\s*(h(?:ours?)?|min(?:ute)?s?)/gi)].reduce((sum, [, amount, unit]) => sum + Number(amount) * (unit.toLowerCase().startsWith('h') ? 60 : 1), 0)
    const bodyLines = new Set([...content.querySelectorAll('li')].map((li) => tidy(li.textContent)))
    const lines = recipe.text_lines.filter((line) => line.line_type === 'ul' && /^ingredients\b/i.test(line.section ?? '')).map((line) => tidy(line.text))
    const nutritionPerServing = recipe.text_lines.flatMap(({ text, section }) => {
      const line = tidy(text)
      if (!/^nutritional? (?:information|facts)$/i.test(section ?? '') || !bodyLines.has(line)) return []
      const match = line.match(/^(Calories|Carbohydrates|Sugar|Protein|Fat|Fiber|Sodium|Cholesterol) per serving:\s*(\d+(?:\.\d+)?)\s*(kcal|mg|g)$/)
      return match ? [{ name: match[1], amount: Number(match[2]), unit: match[3] }] : []
    })
    if (!title || title.length > 120 || !body.includes(time) || !body.includes(servingLabel) || !Number.isInteger(servings) || servings < 1 || servings > 16 || totalMinutes < 5 || totalMinutes > 120 || !lines.every((line) => bodyLines.has(line))) {
      reject('snapshot-facts-unverified'); continue
    }
    if (/\b(batter|sauce|marinade|dressing|jam|pickle|syrup|garnish)\s*$|\b(chews|cocktail|dessert|pudding|sweets|cake|glop)\b|^Ponche de Crème$/i.test(title) || /Beverage|Dessert|Appetizer|Sauce|Condiment/i.test(recipe.infobox.category ?? '')) { reject('outside-meal-collection'); continue }
    const sourceCategory = (recipe.infobox.category ?? '').split(':').at(-1).replace(/_recipes$/i, '')
    const knownCuisine = /^(Indian|Peruvian|Mexican)$/i.test(sourceCategory) ? sourceCategory : null
    const category = /breakfast/i.test(sourceCategory) ? 'Breakfast' : /salad|sandwich|\bwraps?\b/i.test(sourceCategory + ' ' + title) ? 'Lunch' : 'Dinner'
    candidates.push({
      url, title, lines, servings, times: { prepMinutes: splitTime ? Number(splitTime[1]) : null, cookMinutes: splitTime ? Number(splitTime[2]) : null, totalMinutes },
      category, cuisine: knownCuisine, tags: [category, ...(/vegetarian/i.test(sourceCategory) ? ['Vegetarian'] : [])],
      publisher: 'Wikibooks Cookbook', author: 'Wikibooks contributors', checkedAt, reportedTiming: time,
      nutritionPerServing: nutritionPerServing.length ? nutritionPerServing : undefined,
      reuse: { policy: 'cc-by-sa-4.0', termsUrl: wikiTerms, licenseUrl: wikiLicense, snapshotUrl: `https://en.wikibooks.org/w/index.php?oldid=${revision}` },
    })
  } finally { window.close() }
}

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
try {
  const { pilotCatalog } = await server.ssrLoadModule('/src/data/pilotCatalog.ts')
  const { dimensionOf } = await server.ssrLoadModule('/src/domain/units.ts')
  const { assertCatalog } = await server.ssrLoadModule('/src/domain/catalogValidation.ts')
  const result = normalizeBatch(candidates, pilotCatalog, dimensionOf)
  assertCatalog({ recipes: [...pilotCatalog.recipes, ...result.recipes], ingredients: [...pilotCatalog.ingredients, ...result.ingredients], offers: pilotCatalog.offers })
  const counts = Object.fromEntries(Object.entries(Object.groupBy([...rejects, ...result.decisions], (item) => item.reason)).map(([reason, rows]) => [reason, rows.length]))
  console.log(JSON.stringify({ accepted: result.recipes.length, counts, byPublisher: Object.fromEntries(Object.entries(Object.groupBy(result.recipes, (recipe) => recipe.source.publisher)).map(([publisher, rows]) => [publisher, rows.length])) }, null, 2))
  if (mode === '--write') {
    const rows = (items) => items.map((item) => '    ' + JSON.stringify(item)).join(',\n')
    await writeFile('src/data/bulkRecipeBatch.json', `{\n  "recipes": [\n${rows(result.recipes)}\n  ]\n}\n`)
    await writeFile('src/data/bulkIngredientDefinitions.json', `[\n${rows(result.ingredients)}\n]\n`)
    await writeFile('docs/data/BULK_RECIPE_IMPORT.json', JSON.stringify({ checkedAt, counts, decisions: [...rejects, ...result.decisions] }, null, 2) + '\n')
  }
} finally { await server.close() }
