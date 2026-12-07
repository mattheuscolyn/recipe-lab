// Synthetic household guide. No recipe instructions are imported from a publisher.
import { reviewedRealRecipes } from '../data/reviewedRecipeCatalogV3'
import type { AcceptedWeekPlan } from '../domain/weekDraftAcceptanceV3'
import type { StructuredStep } from '../domain/recipeV3'
export function cookingFixture() {
  const recipe=structuredClone(reviewedRealRecipes[0])
  recipe.identity.title='Practice bowl'
  recipe.identity.description='A synthetic cooking walkthrough.'
  recipe.identity.revisionId='revision-practice'
  const evidenceIds=['evidence-practice']
  recipe.source.evidence=[{evidenceId:evidenceIds[0],kind:'manual-source-review',confidence:'reviewed',capturedAt:null,sourceUrl:null,sourceLabel:'Practice fixture',reviewerNote:null}]
  recipe.source.canonicalUrl='https://example.com/practice'
  recipe.source.rights.factualMetadataUse='approved'
  recipe.review.structuredStepsReviewed=true
  recipe.review.safetyReviewed=true
  recipe.review.methodIndependentlyWritten=true
  recipe.equipmentReviewState='editor-reviewed'
  recipe.equipment=[]
  recipe.review.ingredientCompletenessReviewed=true
  recipe.review.recommendationDecisions={ingredientNormalization:'approved',outputScaling:'approved',mealPortions:'approved',effort:'approved'}
  recipe.output.scaling={policy:'linear-reviewed',allowedMultipliers:[1,2],note:null}
  recipe.legacyMethodSummary=[]
  recipe.subrecipes=[]
  const r=recipe.requirements[0]
  recipe.requirements=[{...r,evidenceIds,confidence:'reviewed',originalText:'Practice oats',canonicalIngredientId:'ingredient-practice',requirementId:'requirement-practice',preparation:null,optional:false,alternatives:[],scaling:'linear',selectedPlanningQuantity:{amount:20,unit:'g',range:null,approximate:false,originalText:null,evidenceIds}}]
  const step:StructuredStep={stepId:'step-sort',stage:'prep',order:1,instruction:'Set out the practice bowl.',ingredientUses:[{requirementId:'requirement-practice',use:'all',quantity:null}],equipmentIds:[],blockingStepIds:[],timer:null,duration:{kind:'active',minutes:null},canPrepareAhead:null,techniqueTipIds:[],evidenceIds}
  recipe.steps=[step,{...step,stepId:'step-rest',stage:'rest',order:2,instruction:'Pause for the practice timer.',blockingStepIds:['step-sort'],ingredientUses:[],timer:{label:'Practice rest',seconds:30}}]
  const recipeId=recipe.identity.recipeId,recipeRevisionId=recipe.identity.revisionId
  const date='2026-12-07', intendedAt='2026-12-08T02:00:00.000Z',batchId='batch-practice',mealRequirementId='meal-requirement-practice'
  // Slice of an accepted week consumed by the guide.
  return {acceptedAt:'2026-12-06T10:00:00Z',request:{recipeSnapshot:[recipe],mealRequirements:[{mealRequirementId,timeZone:'America/Los_Angeles',date}]},draft:{
    meals:[{meal:'dinner',date,status:'planned',mealRequirementId,recipeId,recipeRevisionId,routeId:'route-practice'}],
    allocations:[{mealRequirementId,allocationId:'allocation-practice',state:'proposed',service:'fresh',source:{kind:'planned-batch',batchId}}],
    batches:[{batchId,recipeId,recipeRevisionId,multiplier:2,state:'planned',plannedOutput:{kind:'source-serving',amount:4}}],
    cookEvents:[{cookEventId:'cook-event-practice',batchId,recipeId,recipeRevisionId,state:'planned',intendedAt}],
    selectedRoutes:[{routeId:'route-practice',recipeId,recipeRevisionId,mealRequirementIds:[mealRequirementId],expectedReadyAt:intendedAt,cookingStartsAt:'2026-12-08T01:00:00Z',ingredientSelections:[]}],
  }} as unknown as AcceptedWeekPlan
}
