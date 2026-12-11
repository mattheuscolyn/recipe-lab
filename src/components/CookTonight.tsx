import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CanonicalIngredient } from '../domain/catalog'
import { localDateForInstant, type Batch } from '../domain/planningV3'
import { computeRecipeV3Readiness, type QuantityFact, type RecipeRequirementV3, type RecipeV3 } from '../domain/recipeV3'
import { unitLabel } from '../domain/unitLabel'
import type { AcceptedWeekPlan } from '../domain/weekDraftAcceptanceV3'
import type { WeeklyOperations } from '../domain/weeklyOperations'
import { useHouseholdGuide } from '../cloud/cookingGuide'
import { planCookingBatch } from '../domain/planningV3'
import './CookTonight.css'

type Props = { plan?: AcceptedWeekPlan; otherWeeks?: Record<string,AcceptedWeekPlan>; operations: WeeklyOperations; ingredients: CanonicalIngredient[] }
function useClock(interval: number) {
  const [now,setNow] = useState(Date.now)
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const id = window.setInterval(refresh,interval)
    document.addEventListener('visibilitychange',refresh)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange',refresh) }
  },[interval])
  return now
}
function tonightMeals(plan:AcceptedWeekPlan, now:number) {
  return plan.draft.meals.filter(meal => {
    const slot = plan.request.mealRequirements.find(r=>r.mealRequirementId===meal.mealRequirementId)
    return slot && meal.meal==='dinner' && meal.status==='planned' &&
      localDateForInstant(new Date(now).toISOString(),slot.timeZone)===meal.date
  })
}

const kitchenFractions = new Map([[0.25,'¼'],[0.5,'½'],[0.75,'¾']])
function quantity(q:QuantityFact|null, req:RecipeRequirementV3, batch:Batch) {
  if (!q || req.scaling==='review-required' && batch.multiplier!==1) return req.nonQuantified?.replaceAll('-',' ') ?? 'See source for amount'
  const factor = req.scaling==='fixed' ? 1 : batch.multiplier
  const format = (value:number) => {
    const scaled = Number((value*factor).toPrecision(5))
    const whole = Math.floor(scaled)
    const fraction = kitchenFractions.get(scaled-whole)
    return fraction ? (whole || '') + fraction : String(scaled)
  }
  if (req.scaling==='whole-item' && q.amount!==null && !Number.isInteger(q.amount*factor)) return 'Check source for partial item'
  const amount = q.amount!==null ? format(q.amount) : q.range ? format(q.range.min)+'–'+format(q.range.max) : null
  return amount===null ? 'See source for amount' : (q.approximate?'about ':'')+amount+' '+(q.unit==='clove' && q.amount!==null && q.amount*factor!==1 ? 'cloves' : unitLabel(q.unit))
}
function source(recipe:RecipeV3) {
  try { const url=new URL(recipe.source.canonicalUrl); return ['http:','https:'].includes(url.protocol) && !url.hostname.endsWith('.invalid') ? url.href : null } catch {return null}
}
function Timer({label,seconds,storageKey,current,position}:{label:string;seconds:number;storageKey:string;current:boolean;position:number}) {
  const now=useClock(1000)
  const [end,setEnd]=useState<number|null>(()=>{try {const n=Number(localStorage.getItem(storageKey));return n>0 && Number.isFinite(n)?n:null}catch{return null}})
  function change(value:number|null) {
    setEnd(value)
    try {if(value===null)localStorage.removeItem(storageKey);else localStorage.setItem(storageKey,String(value))} catch { /* Works in memory when storage is unavailable. */ }
  }
  const left=end===null?seconds:Math.min(seconds,Math.max(0,Math.ceil((end-now)/1000)))
  if (!current && end===null) return null
  return <div className="cook-timer"><strong>Step {position} · {label}</strong> <span>{Math.floor(left/60)}:{String(left%60).padStart(2,'0')}</span>
    <button type="button" onClick={()=>change(end===null?Date.now()+seconds*1000:null)}>{end===null?'Start timer':'Clear timer'}</button>
    {end!==null && <small role="status">{left===0?'Timer finished.':'Check here for elapsed time. No background alarm.'}</small>}</div>
}
type Route = AcceptedWeekPlan['draft']['selectedRoutes'][number]
function Guide({recipe:base,batch,session,fromLibrary=false,route,ingredients,onClose,scaleControl}:{session:string;fromLibrary?:boolean;scaleControl?:ReactNode;route?:Route;recipe:RecipeV3;batch:Batch;ingredients:CanonicalIngredient[];onClose:()=>void}) {
  const household = useHouseholdGuide(base)
  const recipe = household ?? base
  const evidence = new Set(recipe.source.evidence.filter(e=>e.confidence==='reported'||e.confidence==='reviewed').map(e=>e.evidenceId))
  const reviewed=(ids:string[])=>ids.length>0 && ids.every(id=>evidence.has(id))
  const steps=(household !== null || computeRecipeV3Readiness(recipe).cookingModeReady) && recipe.review.structuredStepsReviewed &&
    (recipe.review.methodIndependentlyWritten || recipe.source.rights.methodTextUse==='licensed') && recipe.steps.every(s=>reviewed(s.evidenceIds)) ? [...recipe.steps].sort((a,b)=>a.order-b.order) : []
  const key=['recipe-lab.cook-guide.v1',session,batch.batchId,batch.recipeId,batch.recipeRevisionId,batch.multiplier].join('/')
  const [stepId,setStepId]=useState(()=>{try{return localStorage.getItem(key)}catch{return null}})
  const progressId=(position:number)=>household ? String(position) : steps[position]?.stepId
  const index=Math.max(0,steps.findIndex((_,i)=>progressId(i)===stepId))
  const step=steps[index]
  const heading=useRef<HTMLHeadingElement>(null)
  const guide=useRef<HTMLElement>(null)
  const stepAvailable=Boolean(step)
  useEffect(()=>{
    if (stepAvailable) guide.current?.scrollIntoView?.({block:'start',behavior:'instant'})
  },[stepAvailable])
  useEffect(()=>{
    heading.current?.focus({preventScroll:true})
    if (stepAvailable) heading.current?.scrollIntoView?.({block:'nearest',behavior:'instant'})
  },[index,stepAvailable])
  function move(i:number) {const id=progressId(i);if(id){setStepId(id);try{localStorage.setItem(key,id)}catch{/* in-memory navigation */}}}
  const selected=(r:RecipeRequirementV3)=>route?.ingredientSelections.find(x=>x.requirementId===r.requirementId)
  const alternative=(r:RecipeRequirementV3)=>r.alternatives.find(a=>a.alternativeId===selected(r)?.alternativeId)
  const included=recipe.requirements.filter(r=>selected(r)?.selection!=='excluded-optional')
  const describe=(r:RecipeRequirementV3)=>alternative(r)?.label ?? ingredients.find(i=>i.id===r.canonicalIngredientId)?.displayName ?? r.originalText
  const amount=(q:QuantityFact|null,r:RecipeRequirementV3)=>r.confidence!=='reviewed' || !reviewed(r.evidenceIds) || q && !reviewed(q.evidenceIds)?'Check source for amount':quantity(q,r,batch)
  const batchAmount=(r:RecipeRequirementV3)=> r.alternatives.length && !selected(r) ? 'Check saved ingredient choice' :
    amount(alternative(r)?.quantity ?? (selected(r)?.selection==='alternative'?null:r.selectedPlanningQuantity),r)
  const url=source(recipe)
  const notes = recipe.review.methodIndependentlyWritten ? recipe.legacyMethodSummary.filter(line=>line !== 'Follow your own private recipe method. Recipe Lab stores planning facts, not an invented method.') : []
  const scaled = batch.multiplier !== 1
  const numbered = (line:string) => /[0-9¼½¾⅓⅔⅛⅜⅝⅞]|\b(one|two|three|four|half|quarter|third|double|single)\b/i.test(line)
  const scaleWarning = 'Original recipe quantities. Use the batch ingredient amounts in the guide for this plan. Temperatures and times stay as written.'
  const stepEquipment=step?.equipmentIds.flatMap(id=>{
    const item=recipe.equipment.find(e=>e.equipmentId===id && reviewed(e.evidenceIds))
    return item ? [item] : []
  }) ?? []
  return <section ref={guide} className="cook-guide" aria-label="Cooking guide">
    <header><div><small>{fromLibrary?"Recipe batch":"Planned batch"} · {batch.multiplier}× recipe</small><h2>{recipe.identity.title}</h2></div><div className="cook-header-actions">{scaleControl}<button onClick={onClose}>{fromLibrary?"Back to My Recipes":"Back to plan"}</button></div></header>
    <div className="cook-layout"><details className="cook-reference" open={!step} key={step?'guided':'overview'}><summary>Prep &amp; batch ingredients</summary><aside><h3>Before you start</h3>
      <p>{batch.plannedOutput.amount} {batch.plannedOutput.kind==='discrete-item'?batch.plannedOutput.itemName:batch.plannedOutput.kind==='fixed-portion'?'fixed portions':'source servings'}</p>
      {recipe.equipmentReviewState!=='unknown' && recipe.equipment.filter(e=>reviewed(e.evidenceIds)).map(e=><p key={e.equipmentId}>{e.quantity} × {e.kind} {e.sizeOrCapacity}</p>)}
      {stepEquipment.length>0 && <div><h4>For this step</h4><ul>{stepEquipment.map(e=><li key={e.equipmentId}>{e.kind} {e.sizeOrCapacity}</li>)}</ul></div>}
      <div><h4>Batch ingredients ({included.length})</h4><ul>{included.map(r=><li key={r.requirementId}><strong>{describe(r)}</strong>{r.optional?' (optional)':''}<br/>{batchAmount(r)}{r.preparation?' · '+r.preparation:''}</li>)}</ul></div>
      {url && <a href={url} target="_blank" rel="noreferrer">Open original recipe ↗</a>}
    </aside></details><div className="cook-step">{step ? <>
      <h3 tabIndex={-1} ref={heading}>Step {index+1} of {steps.length}</h3>{scaled && numbered(step.instruction) ? <details><summary>Original direction for 1× recipe</summary><p>{scaleWarning}</p><p className="cook-instruction">{step.instruction}</p></details> : <p className="cook-instruction">{step.instruction}</p>}
      <ul className="cook-uses" aria-label="Ingredients for this step">{step.ingredientUses.map((use,i)=>{const r=included.find(x=>x.requirementId===use.requirementId);return r && <li key={i}><strong>{use.use==='quantity'?(alternative(r)?'Check source for divided amount':amount(use.quantity,r)):use.use==='all'?batchAmount(r):use.use==='remaining'?'remaining amount':'divided; see source for amount'}</strong> {describe(r)}{r.optional?' (optional)':''}{r.preparation?' · '+r.preparation:''}</li>})}</ul>
      {step.blockingStepIds.length>0 && <p>After step {step.blockingStepIds.map(id=>steps.findIndex(s=>s.stepId===id)+1).join(', ')}</p>}
      {batch.multiplier!==1 && <small>Ingredient amounts follow the planned batch. Directions and timers use the saved recipe wording.</small>}

    </>:<><h3 tabIndex={-1} ref={heading}>Recipe overview</h3><p>Reviewed step-by-step directions are unavailable for this saved revision.</p><p>{recipe.identity.description}</p>{notes.length>0 && <section><h4>Saved method notes · unverified</h4>{scaled && <p>These notes describe the original 1× recipe. Check the batch ingredient list for planned amounts.</p>}<ol>{notes.map((line,i)=><li key={i}>{line}</li>)}</ol></section>}</>}
    </div></div>{step && <footer className="cook-controls"><div className="cook-timers">{steps.map((s,i)=>s.timer && <Timer key={key+'/'+progressId(i)} {...s.timer} position={i+1} current={index===i} storageKey={key+'/'+progressId(i)+'/timer'}/>)}</div>
      <nav aria-label="Recipe steps"><button disabled={index===0} onClick={()=>move(index-1)}>Back</button><label className="cook-position"><span aria-hidden="true">{index+1} of {steps.length} ▾</span><select aria-label="Jump to step" value={index} onChange={e=>move(Number(e.target.value))}>{steps.map((s,i)=><option key={s.stepId} value={i}>Step {i+1} · {s.stage}</option>)}</select></label>{index+1<steps.length?<button onClick={()=>move(index+1)}>Next step</button>:<button onClick={onClose}>Finish reading</button>}</nav>
    </footer>}</section>
}
export function CookTonight({plan:current,otherWeeks,operations,ingredients}:Props) {
  const now=useClock(30000)
  const [open,setOpen]=useState<string|null>(null)
  const plan=[current,...Object.values(otherWeeks ?? {}).filter(p=>p.request.horizon.start!==current?.request.horizon.start)].find(p=>
    p?.request.mealRequirements.some(r=>localDateForInstant(new Date(now).toISOString(),r.timeZone)===r.date))
  const meals=plan?tonightMeals(plan,now):[]
  const cards=new Map<string,{title:string;note:string;batch?:Batch;recipe?:RecipeV3;route?:Route;time?:string;reheat?:string}>()
  for(const meal of meals) {
    const slot=plan!.request.mealRequirements.find(r=>r.mealRequirementId===meal.mealRequirementId)!
    const allocations=plan!.draft.allocations.filter(a=>a.mealRequirementId===slot.mealRequirementId && a.state!=='cancelled')
    for(const a of allocations) {
      const src=a.source
      const batch=src.kind==='planned-batch'?plan!.draft.batches.find(b=>b.batchId===src.batchId && b.state!=='cancelled'):undefined
      const event=batch && plan!.draft.cookEvents.find(e=>e.batchId===batch.batchId && e.recipeId===batch.recipeId && e.recipeRevisionId===batch.recipeRevisionId && e.state!=='cancelled')
      const lot=src.kind==='prepared-lot' ? plan!.request.preparedLots.find(l=>l.preparedFoodLotId===src.preparedFoodLotId) : undefined
      const origin=batch ?? lot
      const recipe=origin && plan!.request.recipeSnapshot.find(r=>r.identity.recipeId===origin.recipeId && r.identity.revisionId===origin.recipeRevisionId)
      const title=recipe?.identity.title??'Planned dinner'
      const matchingRoutes=plan!.draft.selectedRoutes.filter(r=>r.recipeId===batch?.recipeId && r.recipeRevisionId===batch?.recipeRevisionId && r.mealRequirementIds.includes(slot.mealRequirementId) && r.expectedReadyAt===event?.intendedAt)
      // The generator gives a batch, its event and its route the same suffix.
      const route=matchingRoutes.find(r=>batch?.batchId==='batch-'+r.routeId.replace(/^route-/, '') && event?.cookEventId==='cook-event-'+r.routeId.replace(/^route-/, ''))
      const timeLabel=(iso:string)=>new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',timeZone:slot.timeZone}).format(new Date(iso))
      const time=route?.cookingStartsAt && event ? 'Start '+timeLabel(route.cookingStartsAt)+' · Ready '+timeLabel(event.intendedAt) : undefined
      const note=operations.eaten[slot.mealRequirementId] || a.state==='served'?'Meal recorded':a.service!=='fresh'?'Planned leftovers':batch && (operations.cooked[batch.batchId] || batch.state==='prepared' || event?.state==='completed')?'Already prepared':!event || localDateForInstant(event.intendedAt,slot.timeZone)!==meal.date?'See the saved cooking schedule':''
      const method=recipe?.suitability.reheatMethod
      const reheat=note==='Planned leftovers' && recipe?.review.safetyReviewed && method?.confidence==='reviewed' && method.value && method.evidenceIds.length && method.evidenceIds.every(id=>recipe.source.evidence.some(e=>e.evidenceId===id && e.confidence==='reviewed')) ? method.value : undefined
      cards.set((batch?.batchId??a.allocationId)+note,{title,note,batch,recipe,route,time,reheat})
    }
  }
  const active=[...cards.values()].find(c=>!c.note && c.batch?.batchId===open)
  if(plan && active?.recipe && active.batch) return <Guide key={plan.acceptedAt+active.batch.batchId+active.recipe.identity.revisionId} recipe={active.recipe} route={active.route} batch={active.batch} session={plan.acceptedAt} ingredients={ingredients} onClose={()=>{setOpen(null);requestAnimationFrame(()=>document.getElementById('cook-tonight-heading')?.focus())}}/>
  return <section className="cook-tonight"><h2 id="cook-tonight-heading" tabIndex={-1}>Cook tonight</h2>
    {!cards.size && <p>{current?'No dinner scheduled for today in this saved plan.':'Save a meal plan to see tonight’s dinner here.'}</p>}
    {[...cards].map(([id,c])=><div key={id}><strong>{c.title}</strong>{!c.note && c.time && <span>{c.time}</span>}{c.note?<span>{c.note}{c.note==='Planned leftovers' && <p>{c.reheat ?? 'No reviewed reheating directions saved for this meal.'}</p>}</span>:c.batch && c.recipe?<button onClick={()=>setOpen(c.batch!.batchId)}>{cards.size===1?'Open cooking guide':'Cook '+c.title}</button>:<span>Recipe revision unavailable</span>}</div>)}
  </section>
}

export function LibraryCookingGuide({recipe,ingredients,onClose}:{recipe:RecipeV3;ingredients:CanonicalIngredient[];onClose:()=>void}) {
  const [multiplier,setMultiplier]=useState(1)
  const batches = [...new Set([1,...(recipe.output.scaling.allowedMultipliers ?? [])])].flatMap(value=>{
    try { return [planCookingBatch(recipe,{batchId:'batch-library',groceryDemandId:'grocery-demand-library',multiplier:value})] }
    catch { return [] }
  })
  const batch=batches.find(b=>b.multiplier===multiplier)
  if (!batch) return <section><h2>{recipe.identity.title}</h2><p>This revision needs a reviewed batch yield before cooking.</p>{source(recipe) && <a href={source(recipe)!}>Open original recipe</a>} <button onClick={onClose}>Back to My Recipes</button></section>
  const scaleControl=<label className="cook-scale"><span>Recipe scale</span><select value={multiplier} onChange={e=>setMultiplier(Number(e.target.value))}>{batches.map(b=><option key={b.multiplier} value={b.multiplier}>{b.multiplier}×</option>)}</select></label>
  return <Guide key={multiplier} recipe={recipe} batch={batch} session="my-recipes" fromLibrary ingredients={ingredients} onClose={onClose} scaleControl={scaleControl}/>
}
