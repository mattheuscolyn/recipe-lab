import { createContext, useContext, useEffect, useState } from 'react'
import { z } from 'zod'
import { computeRecipeV3Readiness, equipmentRequirementSchema, evidenceRefSchema, recipeV3Schema, structuredStepSchema, type RecipeV3 } from '../domain/recipeV3'

type Reader = (recipeId: string, revisionId: string) => Promise<unknown>
export const CookingGuideReader = createContext<Reader | null>(null)
const overlay = z.object({
  steps: z.array(structuredStepSchema).min(1).max(100),
  evidence: z.array(evidenceRefSchema).min(1),
  equipment: z.array(equipmentRequirementSchema),
}).strict()

export function applyReviewedHouseholdGuide(base: RecipeV3, raw: unknown) {
  const value = overlay.safeParse(raw)
  if (!value.success || base.source.rights.factualMetadataUse !== 'private-household' ||
      base.source.rights.methodTextUse !== 'independent-summary-only') return null
  const reviewed = new Set(value.data.evidence.filter(e => e.confidence === 'reviewed').map(e => e.evidenceId))
  if (value.data.steps.some(s => s.evidenceIds.some(id => !reviewed.has(id)))) return null
  const candidate: RecipeV3 = {
    ...base, steps: value.data.steps, equipment: value.data.equipment, equipmentReviewState: 'editor-reviewed',
    source: {...base.source, evidence: [...base.source.evidence, ...value.data.evidence]},
    review: {...base.review, methodIndependentlyWritten: true, structuredStepsReviewed: true, safetyReviewed: true},
  }
  candidate.review.readiness = computeRecipeV3Readiness(candidate)
  if (candidate.review.readiness.blockers.length) return null
  const parsed = recipeV3Schema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

export function useHouseholdGuide(base: RecipeV3) {
  const read = useContext(CookingGuideReader)
  const [loaded, setLoaded] = useState<{base:RecipeV3;read:Reader;recipe:RecipeV3} | null>(null)
  useEffect(() => {
    if (!read || base.source.rights.factualMetadataUse !== 'private-household') return
    const reader = read
    let generation = 0
    async function refresh() {
      const request = ++generation
      if (document.hidden) { setLoaded(null); return }
      try {
        const recipe = applyReviewedHouseholdGuide(base, await reader(base.identity.recipeId, base.identity.revisionId))
        if (request === generation) setLoaded(recipe ? {base,read:reader,recipe} : null)
      } catch { if (request === generation) setLoaded(null) }
    }
    void refresh()
    const timer = window.setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
    return () => { generation++; clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [base,read])
  return loaded?.base === base && loaded.read === read ? loaded.recipe : null
}
