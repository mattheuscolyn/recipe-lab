import type { RecipeV3 } from '../domain/recipeV3'

export function MealRecipeChoice({ label, meal, recipes, onChoose, disabled }: {
  label: string
  meal: 'breakfast' | 'lunch' | 'dinner'
  recipes: RecipeV3[]
  onChoose: (recipeId: string) => void
  disabled?: boolean
}) {
  const choices = recipes.filter(({ mealRoles, identity }) => identity.lifecycle !== 'retired' &&
    (mealRoles.primary.includes(meal) || (meal === 'lunch' && mealRoles.primary.includes('dinner'))))
  if (!choices.length) return null
  return <select aria-label={`Choose recipe for ${label}`} value="" disabled={disabled} onChange={(event) => {
    if (event.target.value) onChoose(event.target.value)
  }}>
    <option value="">Choose a recipe</option>
    {choices.map(({ identity }) => <option key={identity.recipeId} value={identity.recipeId}>{identity.title}</option>)}
  </select>
}
