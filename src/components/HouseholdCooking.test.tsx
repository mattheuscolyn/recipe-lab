import {render,screen,fireEvent,waitFor} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import App from '../App'
import {CookingGuideReader} from '../cloud/cookingGuide'
import {buildPersonalRecipeRevision, importedRecipeToPersonalInput, PERSONAL_RECIPE_STORAGE_KEY} from '../domain/personalRecipesV3'
import {libraryRecipes,libraryIngredients} from '../data/recipeLibrary'
import {exportHousehold} from '../domain/householdTransfer'
import {seedCookingPlan} from '../test/seedCookingPlan'
import {cookingFixture} from '../test/cookingFixture'

it('reads the selected library revision and the separately pinned dinner revision only on opening',async()=>{
 localStorage.clear()
 vi.setSystemTime(new Date('2026-12-08T02:00:00Z'))
 try {
  seedCookingPlan(localStorage)
  const input=importedRecipeToPersonalInput(libraryRecipes.find(r=>r.title==='Turkey stir-fry')!,'2026-12-05T18:00:00.000Z')
  const old=buildPersonalRecipeRevision(input,libraryIngredients)
  input.revision++
  const recipe=buildPersonalRecipeRevision(input,libraryIngredients)
  localStorage.setItem(PERSONAL_RECIPE_STORAGE_KEY,JSON.stringify({schemaVersion:1,customIngredients:[],recipes:[{personalRecipeId:input.personalRecipeId,activeRevisionId:recipe.identity.revisionId,revisions:[{input,recipe}]}]}))
  const template=cookingFixture().request.recipeSnapshot[0]
  const marker='Arrange the practice vegetables in the bowl.'
  const overlay={equipment:[],evidence:template.source.evidence,steps:[{...template.steps[0],instruction:marker,ingredientUses:[{requirementId:recipe.requirements[1].requirementId,use:'all',quantity:null}]}]}
  const read=vi.fn(async (_:string,revision:string)=>revision===recipe.identity.revisionId?overlay:null)
  const ui=render(<CookingGuideReader.Provider value={read}><App/></CookingGuideReader.Provider>)
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Start cooking'}))
  expect(await screen.findByText(marker)).toBeVisible()
  expect(screen.getByLabelText('Recipe scale')).toHaveValue('1')
  expect(read).toHaveBeenCalledWith(recipe.identity.recipeId,recipe.identity.revisionId)
  expect(exportHousehold(localStorage,new Date().toISOString())).not.toContain(marker)
  expect(JSON.stringify(localStorage)).not.toContain(marker)
  fireEvent.click(screen.getByRole('button',{name:'Back to My Recipes'}))
  fireEvent.click(screen.getByRole('button',{name:'Plan'}))
  fireEvent.click(screen.getByRole('button',{name:'Open cooking guide'}))
  await waitFor(()=>expect(read).toHaveBeenCalledWith(old.identity.recipeId,old.identity.revisionId))
  expect(screen.queryByText(marker)).toBeNull()
  ui.unmount()
  render(<App/>)
  fireEvent.click(screen.getByRole('button',{name:'Start cooking'}))
  expect(screen.queryByText(marker)).toBeNull()
 } finally {vi.useRealTimers();localStorage.clear()}
})
