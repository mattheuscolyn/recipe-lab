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
  expect(screen.getByText(/Practice oats · 40 g/)).toBeVisible()
  expect(button('Back')).toBeDisabled()
  click('Next step');click('Start timer')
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
  expect(screen.queryByText(/Practice oats · 40 g/)).toBeNull()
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
