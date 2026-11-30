import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'

const dataset = 'https://huggingface.co/datasets/gossminn/wikibooks-cookbook/resolve/49fb73ea07d2a1380c15197db5589934937457ed/'
const run = promisify(execFile)
const cache = process.argv[2]
if (!cache) throw new Error('Usage: node scripts/fetch-wikibooks.mjs <cache-dir>')
await mkdir(cache, { recursive: true })

async function fetchFile(path, filename, maxBuffer) {
  const file = join(cache, filename)
  try { return await readFile(file, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
  const { stdout } = await run('curl', ['-fLsS', '--max-time', '30', '--retry', '2', '--retry-max-time', '45', dataset + path], { maxBuffer })
  await writeFile(file, stdout, { flag: 'wx' })
  return stdout
}

const records = JSON.parse(await fetchFile('recipes_parsed.mini.json', 'index.json', 30_000_000))
const categories = /(?:Beef|Chicken|Poultry|Fish|Salmon|Pasta|Soup|Salad|Sandwich|Lentil|Tofu|Vegetable|Vegetarian|Bean|Indian|Peruvian|Mexican|Pork|Rice|Seafood|Stew|Casserole|Breakfast|Egg|Turkey|Lamb|Noodle|Curry|Meat|Thai|Chinese|Korean|Greek|Italian|Vietnamese|Spanish|American|French|Middle_Eastern|Main_Dish)_recipes/i
const mealTitle = /\b(soup|chowder|stew|chili|casserole|skillet|chicken|salmon|tofu|noodles|pasta|tacos|lentils|pork|turkey|risotto|salad|curry|sandwich|wrap|frittata|omelet|omelette)\b/i
const time = /^(?:(?:about|approximately) )?\d+(?:\s*[–—-]\s*\d+)? (?:mins?|minutes?|hours?|h)(?:[ ,]+\d+ (?:mins?|minutes?))?$/i
const splitTime = /^prep(?:aration)?:\s*\d+\s*(?:min(?:ute)?s?)\s*(?:cook(?:ing)?|bak(?:e|ing)):\s*\d+\s*(?:min(?:ute)?s?)$/i
const candidates = records.filter(({ filename, recipe_data: row }) =>
  /^recipes\/recipe_\d+_\d+\.html$/.test(filename) &&
  /^https:\/\/en\.wikibooks\.org\/wiki\/Cookbook:/.test(row.url) &&
  /^(?:serves\s+)?([1-9]|1[0-6])(?:\s+(?:servings?|people|portions?))?$/i.test(row.infobox?.servings?.trim() ?? '') &&
  (time.test(row.infobox?.time?.trim() ?? '') || splitTime.test(row.infobox?.time?.trim() ?? '')) &&
  (categories.test(row.infobox?.category ?? '') || mealTitle.test(row.title)))
await writeFile(join(cache, 'candidates.json'), JSON.stringify(candidates))
let index = 0
await Promise.all(Array.from({ length: 3 }, async () => {
  while (index < candidates.length) {
    const { filename } = candidates[index++]
    await fetchFile(filename, filename.split('/').at(-1), 2_000_000)
    await new Promise((resolve) => setTimeout(resolve, 220))
  }
}))
console.log(`Cached ${candidates.length} Wikibooks recipe snapshots`)
