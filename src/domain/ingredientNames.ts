import type { CanonicalIngredient } from './catalog'

const preparationPattern = /^(?:(?:finely|thinly|roughly|coarsely|freshly) )?(?:chopped|minced|grated|shredded|sliced|diced|crushed|peeled|trimmed)\b/i

export function splitIngredientPreparation(value: string) {
  const [first, ...clauses] = value.split(/,\s*/)
  const leading = first.match(preparationPattern)
  const trailing = clauses.filter((part) => preparationPattern.test(part))
  const name = [leading ? first.slice(leading[0].length).trim() : first, ...clauses.filter((part) => !preparationPattern.test(part))].join(', ')
  return { name: name.trim(), preparation: [...(leading ? [leading[0]] : []), ...trailing].join(', ') || null }
}

export function suspiciousIngredientName(name: string) {
  return /^\s*[-–—•]|^\s*(?:about\s+)?[\d¼½¾⅓⅔⅛]+(?:[\s./-]|$)|\b\d+(?:\.\d+)?\s*(?:fl\s*oz|ounces?|oz|lbs?|pounds?|grams?|cups?|cloves?|stalks?|tsp|tbsp|inches?)\b|\b(?:to taste|for serving|as needed|for garnish)\b/i.test(name)
    || splitIngredientPreparation(name).name !== name.trim()
}

export function isSelectableIngredient(ingredient: CanonicalIngredient) {
  return !ingredient.retired && !ingredient.id.startsWith('ingredient-bulk-') && !suspiciousIngredientName(ingredient.displayName)
}
