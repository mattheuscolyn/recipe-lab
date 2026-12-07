import { CookTonight } from "./CookTonight";
import { loadPackageOffers } from '../domain/basketPricing'
import { curatedRecipes } from '../domain/recipeNotes'
import { appStorage } from '../cloud/storage'
import { useEffect, useRef, useState } from "react";
import { libraryIngredients as canonicalIngredients } from "../data/ingredientCatalog";
import { inspectPersonalRecipeLibrary, personalIngredientCatalog } from "../domain/personalRecipesV3";
import { pinOtherMealChoices, preservedOtherMeals, requestSavedWeekEdit, type SavedWeekEdit } from "../domain/savedWeekEdits";
import { generateWeekDraftAsync } from "../domain/generateWeekDraftAsync";
import { PrepChecklist } from "./PrepChecklist";
import { applyHouseholdPrepReviews, loadPrepReviews, resolvePrepReviews } from "../domain/householdPrepReview";
import type { PersonalDataV3 } from "../domain/personalDataV3";
import type { PantryLot } from "../domain/personalData";
import { pantryAvailability, type UpdateWeeklyOperations, type WeeklyOperations } from "../domain/weeklyOperations";
import { localDateForInstant } from "../domain/planningV3";
import { WeeklyCooking } from "./WeeklyCooking";
import { GenerateWeekExperience } from "./GenerateWeekExperience";
import {
  AcceptedWeekCalendar,
  AcceptedWeekGrocery,
} from "./AcceptedWeekPlan";
import {
  loadAcceptedWeekPlan,
  savedWeekFor,
  reviewWeekDraftAcceptance,
  commitAcceptedWeekPlan,
  rollbackAcceptedWeekPlanTransaction,
  type AcceptedWeekPlan,
  type AcceptedWeekPlanEnvelope,
} from "../domain/weekDraftAcceptanceV3";

export function V3PlannerPreview({
  current, pantryLots, operations, onOperations, weekStart, onWeekChange, onGrocery, onManageRecipes,
}: {
  current: PersonalDataV3;
  pantryLots: PantryLot[];
  operations: WeeklyOperations;
  onOperations: UpdateWeeklyOperations;
  weekStart: string;
  onWeekChange: (week: string) => void;
  onGrocery: () => void;
  onManageRecipes: () => void;
}) {
  const [acceptedPlan, setAcceptedPlan] =
    useState<AcceptedWeekPlanEnvelope | null>(
      () => loadAcceptedWeekPlan(appStorage()).envelope,
    );
  const [editingWeek, setEditingWeek] = useState(false);
  const [feedbackRevision, setFeedbackRevision] = useState(0);
  const [weekEditMessage, setWeekEditMessage] = useState("");
  const [weekEdit, setWeekEdit] = useState<{ candidate: AcceptedWeekPlan; fingerprint: string; otherMealsChanged: number } | null>(null);
  const editReviewRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (weekEdit) editReviewRef.current?.focus();
  }, [weekEdit]);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const pantry = pantryAvailability(pantryLots, localDateForInstant(new Date().toISOString(), timeZone));
  const visiblePlan = savedWeekFor(acceptedPlan, weekStart);
  const privateLibrary = inspectPersonalRecipeLibrary(appStorage()).library;
  const cookingIngredients = privateLibrary ? personalIngredientCatalog(privateLibrary, canonicalIngredients) : canonicalIngredients;
  const editWeek = async (edit: SavedWeekEdit) => {
    if (!acceptedPlan || editingWeek || weekEdit) return;
    setEditingWeek(true);
    setWeekEditMessage("Recalculating meals, cooking batches, and groceries…");
    try {
      const library = inspectPersonalRecipeLibrary(appStorage()).library;
      const reviewed = applyHouseholdPrepReviews(library ? curatedRecipes(library) : [], library ? resolvePrepReviews(library, loadPrepReviews()) : []);
      const { generationRequest, request, targetId, unlockMealRequirementId } = requestSavedWeekEdit(acceptedPlan.current, edit, pantry, reviewed.recipes, reviewed.assessments);
      const previousPlanKey = `${acceptedPlan.current.acceptedAt}:${acceptedPlan.current.draft.proposalId}`;
      const packageChoices = { ...request.packageChoices, ...operations.packageChoices?.[previousPlanKey] };
      const ingredients = library ? personalIngredientCatalog(library, canonicalIngredients) : canonicalIngredients;
      const prices = loadPackageOffers(ingredients);
      const draft = await generateWeekDraftAsync({
        request: { ...(edit.action === "lock" ? generationRequest : pinOtherMealChoices(generationRequest, acceptedPlan.current.draft, targetId)), prices, packageChoices },
        ingredients,
        options: { maxSearchNodes: 12_000, maxOptionsPerRequirement: 10, maxCompleteSolutions: 8, maxRoutes: 1_200, maxPrepWindowsPerRoute: 1, maxStoredMealsPerBatch: 4 },
      });
      const target = draft.meals.find(({ mealRequirementId }) => mealRequirementId === targetId);
      if (edit.action !== "skip" && target?.status !== "planned") throw new Error("No feasible recipe fits this change. Your saved week is still available.");
      if (edit.action !== "lock" && !preservedOtherMeals(acceptedPlan.current.draft, draft, targetId)) throw new Error("This edit would change another meal. The saved week is unchanged.");
      const review = reviewWeekDraftAcceptance({
        mode: "real", request: { ...request, prices, packageChoices }, draft, current: acceptedPlan.current.personalData,
        acceptedAt: new Date().toISOString(), confirmReplaceProspective: true, unlockMealRequirementId,
      });
      if (!review.candidate) throw new Error(review.blockers.map(({ message }) => message).join(" ") || "The edit could not be saved safely.");
      const previous = new Map(acceptedPlan.current.draft.meals.map((meal) => [meal.mealRequirementId, meal]));
      const otherMealsChanged = draft.meals.filter((meal) => {
        const prior = previous.get(meal.mealRequirementId);
        return meal.mealRequirementId !== targetId && (prior?.recipeId !== meal.recipeId || prior.status !== meal.status || prior.service !== meal.service);
      }).length;
      const recipe = request.recipeSnapshot.find(({ identity }) => identity.recipeId === target?.recipeId);
      setWeekEdit({ candidate: review.candidate, fingerprint: acceptedPlan.fingerprint, otherMealsChanged });
      setWeekEditMessage(`${edit.date} ${edit.meal} · ${recipe?.identity.title ?? "Skipped"}${recipe ? ` · ${target?.requestedPortions} portions` : ""}.`);
    } catch (error) {
      setWeekEditMessage(error instanceof Error ? error.message : "The week could not be recalculated.");
    } finally {
      setEditingWeek(false);
    }
  };
  const saveWeekEdit = () => {
    if (!weekEdit) return;
    const result = commitAcceptedWeekPlan(appStorage(), weekEdit.candidate, { expectedFingerprint: weekEdit.fingerprint, activationEnabled: true });
    if (result.envelope) { setAcceptedPlan(result.envelope); setWeekEdit(null); }
    setWeekEditMessage(result.persisted ? "Week and shopping list updated." : result.error ?? "Could not save the edit.");
  };

  return (
    <main className="content-page v3-preview-page">
      <div className="page-heading plan-heading">
        <div><h1>Weekly Plan</h1></div>
        {visiblePlan ? <div className="plan-shortcuts">
          <a className="inline-action" href="#saved-week">View saved week</a>
          <a className="inline-action" href="#daily-cooking">Daily cooking</a>
        </div> : null}
      </div>

      <CookTonight key={acceptedPlan?.fingerprint} plan={acceptedPlan?.current} otherWeeks={acceptedPlan?.weeks} operations={operations} ingredients={cookingIngredients}/>
      <GenerateWeekExperience
        weekStart={weekStart}
        timeZone={timeZone}
        pantry={pantry}
        onManageRecipes={onManageRecipes}
        onWeekChange={onWeekChange}
        currentPersonalData={acceptedPlan?.current.personalData ?? current}
        acceptedPlan={acceptedPlan}
        onAccepted={setAcceptedPlan}
        householdPreferences={current.preferences}
        feedbackRevision={feedbackRevision}
        actualMeals={operations.eaten}
      />

      {visiblePlan ? (
        <section id="saved-week" className="saved-week-section" aria-label="Saved week">
          <AcceptedWeekCalendar
            key={visiblePlan.fingerprint}
            envelope={visiblePlan}
            onEdit={visiblePlan === acceptedPlan ? (edit) => void editWeek(edit) : undefined}
            onFeedback={() => setFeedbackRevision((revision) => revision + 1)}
            busy={editingWeek || Boolean(weekEdit)}
            operations={operations}
          />
          <section className="grocery-toolbar" ref={editReviewRef} tabIndex={-1} aria-label="Saved week changes">
            {weekEditMessage ? <p role="status">{weekEditMessage}</p> : null}
            {weekEdit ? <>
              <p>{weekEdit.otherMealsChanged} other meals change · {weekEdit.candidate.draft.unmetRequirements.length} open meals · {weekEdit.candidate.draft.batches.length} cooking batches.</p>
              <button type="button" className="primary" onClick={saveWeekEdit}>Save calendar edit</button>
              <button type="button" onClick={() => { setWeekEdit(null); setWeekEditMessage("Edit discarded."); }}>Discard edit</button>
            </> : null}
            {onGrocery ? <button type="button" className="primary" onClick={onGrocery}>View grocery list</button> : null}
            {acceptedPlan?.previous && visiblePlan === acceptedPlan && !weekEdit && !editingWeek ? <button type="button" onClick={() => {
              const result = rollbackAcceptedWeekPlanTransaction(appStorage(), acceptedPlan.fingerprint, new Date().toISOString());
              if (result.envelope) setAcceptedPlan(result.envelope);
              setWeekEditMessage(result.persisted ? "Previous saved week restored." : result.error ?? "Could not restore the previous week.");
            }}>Restore previous saved version</button> : null}
          </section>
          <details className="planning-details">
            <summary>Review saved groceries and packages</summary>
            <AcceptedWeekGrocery envelope={visiblePlan} operations={operations} pantry={pantryLots} onUpdate={onOperations}/>
          </details>
          <WeeklyCooking key={visiblePlan.current.request.horizon.start} plan={visiblePlan.current} operations={operations} pantry={pantryLots} ingredients={cookingIngredients} onUpdate={onOperations}/>
          <PrepChecklist key={visiblePlan.fingerprint} request={visiblePlan.current.request} draft={visiblePlan.current.draft}/>
        </section>
      ) : null}



    </main>
  );
}
