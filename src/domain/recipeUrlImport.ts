import { isSelectableIngredient, splitIngredientPreparation } from './ingredientNames'
import { z } from 'zod'
import type { CanonicalIngredient } from './catalog'
import { normalizedName, parseIngredientLine } from './ingredientLine.mjs'
import { convertQuantity, ingredientForVariant } from './units'

const knownPublishers = new Set(['www.canada.ca', 'canada.ca', 'en.wikibooks.org'])
export const sourceNutritionFields = {
  caloriesKcal: 'Calories (kcal)',
  proteinG: 'Protein (g)',
  carbohydrateG: 'Carbohydrates (g)',
  fatG: 'Fat (g)',
  fiberG: 'Fiber (g)',
} as const
export const sourceNutritionSchema = z.partialRecord(z.enum(['caloriesKcal', 'proteinG', 'carbohydrateG', 'fatG', 'fiberG']), z.number().nonnegative().finite())
export type SourceNutrition = z.infer<typeof sourceNutritionSchema>

export function recipeSourceUrl(input: string): URL {
  const url = new URL(input)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^[a-z][a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) throw new Error('Enter a public HTTPS recipe URL.')
  url.hash = ''
  return url
}

type Values = Record<string, unknown>
function object(value: unknown): Values | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Values : null
}

function findRecipe(value: unknown, depth = 0): Values | null {
  if (depth > 8) return null
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 100)) {
      const recipe = findRecipe(item, depth + 1)
      if (recipe) return recipe
    }
    return null
  }
  const node = object(value)
  if (!node) return null
  const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']]
  if (types.some((type) => typeof type === 'string' && /^(?:https?:\/\/schema\.org\/)?Recipe$/.test(type))) return node
  return findRecipe(node['@graph'], depth + 1) ?? findRecipe(node.mainEntity, depth + 1)
}

function minutes(value: unknown): number | null {
  const match = typeof value === 'string' ? /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(value) : null
  if (!match?.[1] && !match?.[2]) return null
  const result = Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)
  return result <= 2880 ? result : null
}

function servings(value: unknown): number | null {
  if (Array.isArray(value)) {
    const read = value.map(servings)
    return read.length && read.every((entry) => entry === read[0]) ? read[0] : null
  }
  const matched = /^(\d{1,3})(?:\s+(?:servings?|portions?|people))?$/i.exec(String(value ?? '').trim())
  return matched && +matched[1] > 0 && +matched[1] <= 100 ? +matched[1] : null
}

function nutrient(value: unknown, unit: 'kcal' | 'g'): number | undefined {
  const match = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*${unit}$`, 'i').exec(String(value ?? '').trim())
  return match ? Number(match[1]) : undefined
}

function text(value: unknown, limit: number) {
  return typeof value === 'string' ? value.replace(/<[^>]{1,200}>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : ''
}

export function parseRecipeSource(raw: string, ingredients: CanonicalIngredient[]) {
  if (raw.length > 1_000_000) throw new Error('The recipe source exceeds the import size limit.')
  const scripts = raw.trimStart().startsWith('<') ? [...raw.matchAll(/<script\b(?=[^>]*\btype\s*=\s*["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((entry) => entry[1]) : [raw]
  let node: Values | null = null
  for (const script of scripts.slice(0, 60)) {
    try { node = findRecipe(JSON.parse(script)) } catch { continue }
    if (node) break
  }
  if (!node) throw new Error('No readable Recipe structured data was found. Keep the source link and fill the editor manually.')
  const lines = Array.isArray(node.recipeIngredient) ? node.recipeIngredient.slice(0, 100).map((line) => text(line, 300)).filter(Boolean) : []
  const amountChoices = lines.map((originalText) => {
    const parsed = parseIngredientLine(originalText.replace(/^[-–—•]\s+/, ''))
    const { name, preparation } = splitIngredientPreparation(parsed.name)
    const normalized = normalizedName(name)
    const match = ingredients.filter(isSelectableIngredient).filter((ingredient) =>
      [ingredient.displayName, ...ingredient.aliases, ...ingredient.variants.flatMap(({ label }) => [label, `${label} ${ingredient.displayName}`])].some((entry) => normalizedName(entry) === normalized))
    const ingredient = match.length === 1 ? match[0] : undefined
    const compatible = ingredient?.variants.filter((variant) => {
      if (!parsed.quantity) return true
      const basis = ingredientForVariant(ingredient, variant.id)
      try { convertQuantity(parsed.quantity, basis.baseUnit, basis); return true } catch { return false }
    }) ?? []
    const exact = compatible.filter(({ label }) => normalizedName(label) === normalized || normalizedName(`${label} ${ingredient?.displayName}`) === normalized)
    const variant = exact.length === 1 ? exact[0] : compatible.length === 1 ? compatible[0] : undefined
    const basis = ingredient && variant ? ingredientForVariant(ingredient, variant.id) : undefined
    return {
      ingredientId: basis?.id ?? '', variantId: variant?.id ?? '',
      amount: parsed.quantity && !parsed.quantity.approximate && (!ingredient || compatible.length > 0) ? parsed.quantity.amount : null,
      unit: parsed.quantity?.unit ?? basis?.baseUnit ?? 'item', optional: parsed.optional,
      originalText, ingredientName: name, preparation,
    }
  })
  const reported = object(node.nutrition)
  const nutrition: SourceNutrition = {}
  if (reported) {
    const metrics = { caloriesKcal: nutrient(reported.calories, 'kcal'), proteinG: nutrient(reported.proteinContent, 'g'), carbohydrateG: nutrient(reported.carbohydrateContent, 'g'), fatG: nutrient(reported.fatContent, 'g'), fiberG: nutrient(reported.fiberContent, 'g') }
    for (const key of Object.keys(metrics) as (keyof SourceNutrition)[]) {
      const value = metrics[key]
      if (value !== undefined) nutrition[key] = value
    }
  }
  return {
    title: text(node.name, 120), servings: servings(node.recipeYield),
    prepMinutes: minutes(node.prepTime), cookMinutes: minutes(node.cookTime), totalMinutes: minutes(node.totalTime),
    nutrition, ingredients: amountChoices,
  }
}

export async function fetchRecipeSource(input: string, ingredients: CanonicalIngredient[]) {
  const url = recipeSourceUrl(input)
  if (!knownPublishers.has(url.hostname)) throw new Error('Automatic retrieval is available for Canada.ca and English Wikibooks. You can paste permitted Recipe structured data below or enter the facts manually.')
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', mode: 'cors', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000) })
  if (!response.ok || !response.body) throw new Error('The source did not return a readable page. Keep the link and fill the editor manually.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let raw = ''
  let count = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      count += value.byteLength
      if (count > 1_000_000) throw new Error('The source page exceeds the import size limit.')
      raw += decoder.decode(value, { stream: true })
    }
  } finally { await reader.cancel() }
  return parseRecipeSource(raw + decoder.decode(), ingredients)
}
