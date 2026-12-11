import {seedCookingPlan} from "../test/seedCookingPlan"
import {act,fireEvent,render,screen} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {CookTonight} from './CookTonight'
import App from '../App'
import {cookingFixture} from '../test/cookingFixture'
import {emptyWeeklyOperations} from '../domain/weeklyOperations'

beforeEach(()=>{localStorage.clear();vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-08T02:00:00Z'))})
afterEach(()=>vi.useRealTimers())
const button=(name:string)=>screen.getByRole('button',{name})
const click=(name:string)=>fireEvent.click(button(name))
const props=()=>({plan:cookingFixture(),operations:emptyWeeklyOperations(),ingredients:[]})
it('enters from Plan and explains the empty week',()=>{
  render(<App/>);click('Plan')
  expect(screen.getByText('Save a meal plan to see tonight’s dinner here.')).toBeVisible()
})
it('opens the plan-local dinner, scales the batch, resumes and reconciles a timer after sleep',()=>{
  const data=props()
  const ui=render(<CookTonight {...data}/>)
  click('Open cooking guide')
  expect(screen.getByText('Set out the practice bowl.')).toBeVisible()
  expect(screen.getByText('40 g', {selector:'.cook-uses strong'})).toBeVisible()
  expect(button('Back')).toBeDisabled()
  click('Next step');click('Start timer');click('Back')
  expect(screen.getByText('Step 2 · Practice rest')).toBeVisible()
  expect(button('Clear timer')).toBeVisible();click('Next step')
  click('Back to plan');click('Open cooking guide')
  expect(screen.getByText('Step 2 of 2')).toBeVisible()
  vi.setSystemTime(new Date('2026-12-08T02:02:00Z'));act(()=>document.dispatchEvent(new Event('visibilitychange')))
  expect(screen.getByText('Timer finished.')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Jump to step'),{target:{value:'0'}})
  expect(screen.getByText('Step 1 of 2')).toBeVisible()
  expect(Object.keys(localStorage).every(k=>k.startsWith('recipe-lab.cook-guide.v1/'))).toBe(true)
  ui.unmount()
  vi.setSystemTime(new Date('2026-12-08T08:00:00Z'));render(<CookTonight {...data}/>)
  expect(screen.queryByText('Practice bowl')).toBeNull()
})
it('distinguishes leftovers, completed batches and sparse revisions',()=>{
  const data=props()
  data.plan.draft.allocations[0].service='refrigerated-leftover'
  const ui=render(<CookTonight {...data}/>)
  expect(screen.getByText('Planned leftovers')).toBeVisible()
  data.plan.draft.allocations[0].service='fresh';data.plan.draft.batches[0].state='prepared'
  ui.rerender(<CookTonight {...data}/>);expect(screen.getByText('Already prepared')).toBeVisible()
  data.plan.draft.batches[0].state='planned';data.plan.request.recipeSnapshot[0].review.structuredStepsReviewed=false
  ui.rerender(<CookTonight {...data}/>);click('Open cooking guide')
  expect(screen.getByText(/Reviewed step-by-step directions are unavailable/)).toBeVisible()
  expect(screen.queryByText('Set out the practice bowl.')).toBeNull()
  expect(screen.getByRole('link',{name:/Open original/})).toHaveAttribute('href','https://example.com/practice')
})
it('offers the correct revisions for split dinners and keeps divided amounts unassigned',()=>{
  const data=props(),plan=data.plan,r=plan.request.recipeSnapshot[0]
  r.steps[0].ingredientUses[0].use='divided'
  const second=structuredClone(r)
  second.identity={...second.identity,recipeId:'132a2298-e2e1-4417-a45d-d0bf268c2e10',revisionId:'revision-second',title:'Second dish'}
  plan.request.recipeSnapshot.unshift(second)
  const batch={...plan.draft.batches[0],recipeId:second.identity.recipeId,recipeRevisionId:second.identity.revisionId,batchId:'batch-second'}
  plan.draft.batches.push(batch);plan.draft.cookEvents.push({...plan.draft.cookEvents[0],...batch,state:'planned'})
  plan.draft.allocations.push({...plan.draft.allocations[0],allocationId:'allocation-second',source:{kind:'planned-batch',batchId:batch.batchId}})
  render(<CookTonight {...data}/>)
  expect(button('Cook Second dish')).toBeEnabled()
  click('Cook Practice bowl')
  expect(screen.getByText(/divided; see source for amount/)).toBeVisible()
  expect(screen.queryByText(/40 g Practice oats/)).toBeNull()
  click('Next step');click('Back to plan');click('Cook Second dish')
  expect(screen.getByText('Step 1 of 2')).toBeVisible()
})
it('opens a genuine accepted dinner from the Plan tab without modifying plan or stock',()=>{
  seedCookingPlan(localStorage)
  render(<App/>);click('Plan')
  const before=JSON.stringify(localStorage)
  click('Open cooking guide')
  expect(screen.getByRole('region',{name:'Cooking guide'})).toBeVisible()
  click('Back to plan')
  expect(JSON.stringify(localStorage)).toBe(before)
})
it('keeps a dinner’s selected batch amounts beside the direction and identifies original quantities',()=>{
  const data=props(),recipe=data.plan.request.recipeSnapshot[0]
  recipe.identity.title='Chickpea and spinach skillet'
  const chickpeas=recipe.requirements[0]
  chickpeas.originalText='Drained chickpeas'
  chickpeas.selectedPlanningQuantity!.amount=240
  const spinach=structuredClone(chickpeas)
  spinach.requirementId='requirement-spinach'
  spinach.originalText='Baby spinach'
  spinach.selectedPlanningQuantity!.amount=75
  recipe.requirements.push(spinach)
  const step=recipe.steps[0]
  step.instruction='Fold the spinach into the warm chickpeas.'
  step.ingredientUses.push({requirementId:spinach.requirementId,use:'all',quantity:null})
  const ui=render(<CookTonight {...data}/>);click('Open cooking guide')
  expect(screen.getByText(step.instruction)).toBeVisible()
  expect(screen.getByText('480 g', {selector:'.cook-uses strong'}).parentElement).toHaveTextContent('480 g Drained chickpeas')
  expect(screen.getByText('150 g', {selector:'.cook-uses strong'}).parentElement).toHaveTextContent('150 g Baby spinach')
  step.instruction='Fold 75 g spinach into the warm chickpeas.'
  ui.rerender(<CookTonight {...data}/>)
  expect(screen.getByText('Original direction for 1× recipe')).toBeVisible()
  expect(screen.getByText(step.instruction)).not.toBeVisible()
})
it('shows independent notes with batch ingredients and requires reviewed reheating evidence',()=>{
  const data=props(),r=data.plan.request.recipeSnapshot[0]
  r.steps=[];r.legacyMethodSummary=['Fold together in the skillet.']
  const ui=render(<CookTonight {...data}/>);click('Open cooking guide')
  expect(screen.getByText(r.legacyMethodSummary[0])).toBeVisible()
  expect(screen.getByText('40 g')).toBeVisible()
  r.review.methodIndependentlyWritten=false;ui.rerender(<CookTonight {...data}/>)
  expect(screen.queryByText(r.legacyMethodSummary[0])).toBeNull()
  click('Back to plan');data.plan.draft.allocations[0].service='refrigerated-leftover'
  r.suitability.reheatMethod={value:'Use the saved skillet method.',confidence:'reviewed',unknownReason:null,evidenceIds:['evidence-practice']}
  ui.rerender(<CookTonight {...data}/>)
  expect(screen.getByText('Use the saved skillet method.')).toBeVisible()
  r.suitability.reheatMethod.evidenceIds=[];ui.rerender(<CookTonight {...data}/>)
  expect(screen.getByText(/No reviewed reheating/)).toBeVisible()
})
it('uses the generating event and batch to choose alternatives when simultaneous routes share a revision',()=>{
  const data=props(),plan=data.plan,r=plan.request.recipeSnapshot[0].requirements[0]
  r.alternatives.push({alternativeId:'alternative-kale',label:'Chopped kale',canonicalIngredientId:'ingredient-kale',variantId:'variant-fresh',quantity:{...r.selectedPlanningQuantity!,amount:80},relationship:'either-or'})
  const route=plan.draft.selectedRoutes[0]
  route.ingredientSelections=[{requirementId:r.requirementId,selection:'alternative',alternativeId:'alternative-kale'}]
  plan.draft.selectedRoutes.unshift({...route,routeId:'route-other',ingredientSelections:[]})
  plan.draft.meals[0].routeId='route-other'
  render(<CookTonight {...data}/>);click('Open cooking guide')
  expect(screen.getByText('160 g', {selector:'.cook-uses strong'}).parentElement).toHaveTextContent('160 g Chopped kale')
})

it('keeps simultaneous timers independently labelled and clearable across steps',()=>{
  const data=props()
  data.plan.request.recipeSnapshot[0].steps[0].timer={label:'Warm pan',seconds:60}
  render(<CookTonight {...data}/>);click('Open cooking guide');click('Start timer');click('Next step');click('Start timer')
  expect(screen.getAllByRole('button',{name:'Clear timer'})).toHaveLength(2)
  fireEvent.click(screen.getAllByRole('button',{name:'Clear timer'})[0])
  expect(screen.queryByText('Step 1 · Warm pan')).toBeNull()
  expect(screen.getByText('Step 2 · Practice rest')).toBeVisible()
})

it('shows the scaled amount first and preserves approximation and optional preparation',()=>{
  const data=props(),r=data.plan.request.recipeSnapshot[0].requirements[0]
  Object.assign(r,{originalText:'Hoisin',optional:true,preparation:'stirred'})
  Object.assign(r.selectedPlanningQuantity!,{amount:0.125,unit:'cup',approximate:true})
  render(<CookTonight {...data}/>);click('Open cooking guide')
  expect(screen.getByText('about ¼ cup',{selector:'.cook-uses strong'}).parentElement)
    .toHaveTextContent('about ¼ cup Hoisin (optional) · stirred')
})
