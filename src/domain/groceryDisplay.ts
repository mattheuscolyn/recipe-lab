import type { UnitCode } from './catalog'
import { formatAmount, formatKitchenQuantity } from './units'

export const groceryDepartments = ['Produce', 'Meat & Seafood', 'Dairy & Eggs', 'Refrigerated', 'Frozen', 'Bakery', 'Pantry'] as const

export function groceryDepartment(ingredientId: string, variantId: string): typeof groceryDepartments[number] {
  const name = ingredientId.replace(/^ingredient-/, '')
  if (/frozen/.test(variantId)) return 'Frozen'
  if (/canned|dried|powder|ground-spice/.test(variantId)) return 'Pantry'
  if (/chicken(?!.*(stock|broth|bouillon))|beef(?!.*(stock|broth|bouillon))|pork|turkey|cod|salmon|tilapia|halibut|fish-fillet|shrimp|bacon|sausage/.test(name)) return 'Meat & Seafood'
  if (/yogurt|cheese|parmesan|feta|mozzarella|cheddar|sour-cream|heavy-cream|half-and-half|^cream$|^milk$|^whole-milk$|^butter$|^eggs?$/.test(name)) return 'Dairy & Eggs'
  if (/tofu|tempeh|fresh-gnocchi/.test(name)) return 'Refrigerated'
  if (/bread|pita|tortilla|rolls|flatbread/.test(name) && !/crumb/.test(name)) return 'Bakery'
  if (/olive|juice|sauce|vinegar|oil|paste|broth|stock|flour|seed|starch|syrup|^red-pepper-flakes$|^black-pepper$|^cayenne-pepper$/.test(name)) return 'Pantry'
  if (/celery|cilantro|parsley|basil|mint|dill|lemon|lime|onion|garlic|ginger|mushroom|cucumber|tomato|spinach|asparagus|avocado|carrot|potato|pepper|lettuce|cabbage|zucchini|apple|orange|berry|broccoli|kale|squash|scallion|shallot|eggplant/.test(name)) return 'Produce'
  return 'Pantry'
}

export function groceryQuantity(ingredientId: string, amount: number, unit: UnitCode, approximate = false) {
  if (ingredientId === 'ingredient-celery' && unit === 'item') return `${approximate ? '≈' : ''}${formatAmount(amount)} celery ${amount === 1 ? 'stalk' : 'stalks'}`
  if (ingredientId === 'ingredient-tofu' && unit === 'g') return `${approximate ? '≈' : ''}${formatAmount(amount / 28.349523125)} oz`
  return formatKitchenQuantity(amount, unit, approximate).replace('oz by weight', 'oz')
}
