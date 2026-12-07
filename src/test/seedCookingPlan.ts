import {libraryRecipes,libraryIngredients} from '../data/recipeLibrary'
import {buildPersonalRecipeRevision,importedRecipeToPersonalInput} from '../domain/personalRecipesV3'
import {buildGenerateWeekPreviewRequest} from '../domain/generateWeekPreview'
import {generateWeekDraft} from '../domain/weekGeneratorV3'
import {previewPersonalDataV3Migration} from '../domain/personalDataV3'
import {emptyPersonalData} from '../domain/personalData'
import {commitAcceptedWeekPlan,reviewWeekDraftAcceptance} from '../domain/weekDraftAcceptanceV3'

export function seedCookingPlan(storage:Storage) {
  const zone='America/Los_Angeles',acceptedAt='2026-12-05T18:00:00.000Z'
  const recipe=buildPersonalRecipeRevision(importedRecipeToPersonalInput(libraryRecipes.find(r=>r.title==='Turkey stir-fry')!,acceptedAt),libraryIngredients)
  const request=buildGenerateWeekPreviewRequest({weekStart:'2026-12-07',timeZone:zone,mode:'real',includedMeals:{dinner:true,lunch:false,breakfast:false},dinnerDays:[0],
    portions:{dinner:2,lunch:2,breakfast:2},sundayPrep:false,maxDinnerActiveMinutes:120,officeLunches:false,avoidedRecipeIds:[],preferredRecipeIds:[],personalRecipes:[recipe]})
  const draft=generateWeekDraft({request,ingredients:libraryIngredients})
  const current=previewPersonalDataV3Migration(emptyPersonalData(),{timeZone:zone,knownRecipeIds:new Set()}).data
  const review=reviewWeekDraftAcceptance({mode:'real',request,draft,current,acceptedAt})
  if(!review.candidate) throw new Error(JSON.stringify(review.blockers))
  const saved=commitAcceptedWeekPlan(storage,review.candidate,{expectedFingerprint:null,activationEnabled:true})
  if(!saved.persisted) throw new Error(saved.error ?? 'Fixture save failed')
}
