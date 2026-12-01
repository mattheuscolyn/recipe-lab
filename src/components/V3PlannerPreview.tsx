import { curatedRecipes } from '../domain/recipeNotes'
import { appStorage, usingCloudStorage } from '../cloud/storage'
import { useEffect, useMemo, useRef, useState } from "react";
import { libraryIngredients as canonicalIngredients } from "../data/recipeLibrary";
import { inspectPersonalRecipeLibrary, personalIngredientCatalog } from "../domain/personalRecipesV3";
import { pinOtherMealChoices, preservedOtherMeals, requestSavedWeekEdit, type SavedWeekEdit } from "../domain/savedWeekEdits";
import { generateWeekDraftAsync } from "../domain/generateWeekDraftAsync";
import { PrepChecklist } from "./PrepChecklist";
import { applyHouseholdPrepReviews, loadPrepReviews } from "../domain/householdPrepReview";
import type { RecipeV2 } from "../domain/catalog";
import { shiftWeek, weekDates } from "../domain/mealPlan";
import type {
  PersonalDataV3MigrationPreview,
  LoadPersonalDataV3Result,
} from "../domain/personalDataV3";
import type { PantryLot } from "../domain/personalData";
import { pantryAvailability, type UpdateWeeklyOperations, type WeeklyOperations } from "../domain/weeklyOperations";
import { localDateForInstant } from "../domain/planningV3";
import { WeeklyCooking } from "./WeeklyCooking";
import { GenerateWeekExperience } from "./GenerateWeekExperience";
import {
  AcceptedWeekCalendar,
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

const friendlyDate = (
  iso: string,
  options: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
  },
) =>
  new Intl.DateTimeFormat("en-US", options).format(new Date(`${iso}T12:00:00`));

export function V3PlannerPreview({
  preview,
  saved,
  pantryLots,
  operations,
  onOperations,
  weekStart,
  recipes,
  onWeekChange,
  onExit,
  onDownloadBackup,
  onDownloadRecovery,
  onCommit,
  onGrocery,
}: {
  preview: PersonalDataV3MigrationPreview;
  saved: LoadPersonalDataV3Result;
  pantryLots: PantryLot[];
  operations: WeeklyOperations;
  onOperations: UpdateWeeklyOperations;
  weekStart: string;
  recipes: ReadonlyMap<string, RecipeV2>;
  onWeekChange: (week: string) => void;
  onExit: () => void;
  onDownloadBackup: () => void;
  onDownloadRecovery: () => void;
  onCommit: () => { persisted: boolean; error: string | null };
  onGrocery?: () => void;
}) {
  const [reviewing, setReviewing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [commitMessage, setCommitMessage] = useState<string | null>(null);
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
  const week = useMemo(() => weekDates(weekStart), [weekStart]);
  const weekEnd = week[6];
  const choices = new Map(
    preview.data.legacyRecipeChoices.map((choice) => [
      choice.legacySlotId,
      choice,
    ]),
  );
  const requirements = new Map(
    preview.data.mealRequirements.map((requirement) => [
      requirement.mealRequirementId,
      requirement,
    ]),
  );
  const issues = new Map(
    preview.issues
      .filter((issue) => issue.entity === "meal-slot")
      .map((issue) => [issue.legacySlotId, issue]),
  );
  const weekSlots = preview.data.plan.filter(
    ({ date }) => date >= weekStart && date <= weekEnd,
  );
  const timeZone =
    preview.data.mealRequirements[0]?.timeZone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone ??
    "UTC";
  const pantry = pantryAvailability(pantryLots, localDateForInstant(new Date().toISOString(), timeZone));
  const visiblePlan = savedWeekFor(acceptedPlan, weekStart);
  const privateLibrary = inspectPersonalRecipeLibrary(appStorage()).library;
  const cookingIngredients = privateLibrary ? personalIngredientCatalog(privateLibrary, canonicalIngredients) : canonicalIngredients;
  const save = () => {
    const result = onCommit();
    setCommitMessage(
      result.persisted
        ? "Preview snapshot saved separately. Your original planner is still active."
        : result.error,
    );
    if (result.persisted) {
      setConfirmed(false);
      setReviewing(false);
    }
  };

  const editWeek = async (edit: SavedWeekEdit) => {
    if (!acceptedPlan || editingWeek || weekEdit) return;
    setEditingWeek(true);
    setWeekEditMessage("Recalculating meals, cooking batches, and groceries…");
    try {
      const library = inspectPersonalRecipeLibrary(appStorage()).library;
      const reviewed = applyHouseholdPrepReviews(library ? curatedRecipes(library) : [], loadPrepReviews());
      const { generationRequest, request, targetId, unlockMealRequirementId } = requestSavedWeekEdit(acceptedPlan.current, edit, pantry, reviewed.recipes, reviewed.assessments);
      const draft = await generateWeekDraftAsync({
        request: edit.action === "try-another" ? pinOtherMealChoices(generationRequest, acceptedPlan.current.draft, targetId) : generationRequest,
        ingredients: library ? personalIngredientCatalog(library, canonicalIngredients) : canonicalIngredients,
        options: { maxSearchNodes: 12_000, maxOptionsPerRequirement: 10, maxCompleteSolutions: 8, maxRoutes: 1_200, maxPrepWindowsPerRoute: 1, maxStoredMealsPerBatch: 4 },
      });
      const target = draft.meals.find(({ mealRequirementId }) => mealRequirementId === targetId);
      if (edit.action !== "skip" && target?.status !== "planned") throw new Error("No feasible recipe fits this change. Your saved week is still available.");
      if (edit.action === "try-another" && !preservedOtherMeals(acceptedPlan.current.draft, draft, targetId)) throw new Error("This swap would leave another meal without its recipe. The saved week is unchanged.");
      const review = reviewWeekDraftAcceptance({
        mode: "real", request, draft, current: acceptedPlan.current.personalData,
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
      <section className="v3-preview-hero">
        <div>
          <p className="eyebrow">Your weekly plan</p>
          <h1>Plan once. Cook with confidence.</h1>
          <p>
            Generate a practical week from eligible recipes, keep the choices
            you like, and shop from one pantry-aware list.
          </p>
          <div className="v3-preview-actions">
            {visiblePlan ? <a className="cycle-jump" href="#daily-cooking">Daily cooking</a> : null}
            <button type="button" onClick={onDownloadBackup}>
              Download personal-data backup
            </button>
            <button type="button" onClick={onExit}>
              Open classic manual planner
            </button>
          </div>
        </div>
        <aside aria-label="Migration preview summary">
          <span>
            <strong>
              {visiblePlan?.current.draft.meals.filter(
                ({ status }) => status === "planned",
              ).length ?? 0}
            </strong>{" "}
            saved meals
          </span>
          <span>
            <strong>
              {visiblePlan?.current.draft.cookEvents.length ?? 0}
            </strong>{" "}
            cook sessions
          </span>
          <span>
            <strong>{acceptedPlan ? 1 + Object.keys(acceptedPlan.weeks ?? {}).length : 0}</strong> saved weeks
          </span>
        </aside>
      </section>

      {visiblePlan ? (
        <>
          <AcceptedWeekCalendar
            key={visiblePlan.fingerprint}
            envelope={visiblePlan}
            onEdit={visiblePlan === acceptedPlan ? (edit) => void editWeek(edit) : undefined}
            onFeedback={() => setFeedbackRevision((revision) => revision + 1)}
            busy={editingWeek || Boolean(weekEdit)}
            operations={operations}
          />
          <WeeklyCooking key={visiblePlan.current.request.horizon.start} plan={visiblePlan.current} operations={operations} pantry={pantryLots} ingredients={cookingIngredients} onUpdate={onOperations}/>
          <PrepChecklist key={visiblePlan.fingerprint} request={visiblePlan.current.request} draft={visiblePlan.current.draft}/>
          <section className="grocery-toolbar" ref={editReviewRef} tabIndex={-1} aria-label="Saved week changes">
            {weekEditMessage ? <p role="status">{weekEditMessage}</p> : null}
            {weekEdit ? <>
              <p>{weekEdit.otherMealsChanged} other meals change · {weekEdit.candidate.draft.unmetRequirements.length} open meals · {weekEdit.candidate.draft.batches.length} cooking batches.</p>
              <button type="button" className="primary" onClick={saveWeekEdit}>Save calendar edit</button>
              <button type="button" onClick={() => { setWeekEdit(null); setWeekEditMessage("Edit discarded."); }}>Discard edit</button>
            </> : null}
            {onGrocery ? <button type="button" onClick={onGrocery}>Open Grocery</button> : null}
            {acceptedPlan?.previous && visiblePlan === acceptedPlan && !weekEdit && !editingWeek ? <button type="button" onClick={() => {
              const result = rollbackAcceptedWeekPlanTransaction(appStorage(), acceptedPlan.fingerprint, new Date().toISOString());
              if (result.envelope) setAcceptedPlan(result.envelope);
              setWeekEditMessage(result.persisted ? "Previous saved week restored." : result.error ?? "Could not restore the previous week.");
            }}>Restore previous saved version</button> : null}
          </section>
        </>
      ) : null}

      <GenerateWeekExperience
        weekStart={weekStart}
        timeZone={timeZone}
        pantry={pantry}
        onWeekChange={onWeekChange}
        currentPersonalData={
          acceptedPlan?.current.personalData ?? saved.data ?? preview.data
        }
        acceptedPlan={acceptedPlan}
        onAccepted={setAcceptedPlan}
        householdPreferences={preview.data.preferences}
        feedbackRevision={feedbackRevision}
        actualMeals={operations.eaten}
      />

      {saved.error ? (
        <section className="v3-preview-alert danger" role="status">
          <div>
            <strong>Saved preview needs recovery</strong>
            <span>{saved.error}</span>
          </div>
          {saved.recoveryBackup ? (
            <button type="button" onClick={onDownloadRecovery}>
              Download unreadable snapshot
            </button>
          ) : null}
        </section>
      ) : saved.data ? (
        <section
          className={`v3-preview-alert ${saved.stale ? "warning" : "success"}`}
          role="status"
        >
          <div>
            <strong>
              {saved.stale
                ? "Saved preview is out of date"
                : "A v3 preview snapshot is saved"}
            </strong>
            <span>
              {saved.stale
                ? "Your original planner changed. Review a fresh snapshot before replacing the saved preview."
                : "It remains separate; the original planner is still the default and editable version."}
            </span>
          </div>
        </section>
      ) : null}

      <details className="legacy-planner-details">
        <summary>Classic planner migration and compatibility details</summary>
        <section className="v3-week-toolbar">
          <div>
            <p className="eyebrow">Previewed week</p>
            <h2>
              {friendlyDate(weekStart, { month: "long", day: "numeric" })}–
              {friendlyDate(weekEnd, {
                month: "long",
                day: "numeric",
                year: "numeric",
              })}
            </h2>
          </div>
          <div className="v3-week-controls">
            <button
              type="button"
              aria-label="Previous preview week"
              onClick={() => onWeekChange(shiftWeek(weekStart, -1))}
            >
              ←
            </button>
            <button
              type="button"
              aria-label="Next preview week"
              onClick={() => onWeekChange(shiftWeek(weekStart, 1))}
            >
              →
            </button>
          </div>
        </section>

        {weekSlots.length ? (
          <section
            className="v3-preview-week"
            aria-label="New planner weekly preview"
          >
            {week.map((date) => {
              const daySlots = weekSlots.filter((slot) => slot.date === date);
              return (
                <article key={date} className="v3-preview-day">
                  <header>
                    <span>{friendlyDate(date, { weekday: "short" })}</span>
                    <strong>
                      {friendlyDate(date, { month: "short", day: "numeric" })}
                    </strong>
                  </header>
                  {daySlots.length ? (
                    daySlots.map((slot) => {
                      const choice = choices.get(slot.id);
                      const requirement = choice
                        ? requirements.get(choice.mealRequirementId)
                        : null;
                      const issue = issues.get(slot.id);
                      const recipe = recipes.get(slot.recipeId);
                      return (
                        <div
                          className={`v3-preview-meal ${issue ? "needs-review" : ""}`}
                          key={`${slot.id}:${slot.date}:${slot.meal}`}
                        >
                          <div className="v3-meal-top">
                            <span>{slot.meal}</span>
                            {slot.locked ? <b>Locked</b> : null}
                          </div>
                          <strong>
                            {recipe?.emoji ?? "◌"}{" "}
                            {recipe?.title ?? "Unavailable recipe"}
                          </strong>
                          {requirement ? (
                            <>
                              <p>
                                {requirement.requestedPortions} whole meal
                                portion
                                {requirement.requestedPortions === 1 ? "" : "s"}
                              </p>
                              <small>
                                Recipe choice preserved · not allocated to
                                cooking yet
                              </small>
                            </>
                          ) : (
                            <>
                              <p>
                                {slot.servings} legacy serving
                                {slot.servings === 1 ? "" : "s"}
                              </p>
                              <small>
                                {issue?.message ??
                                  "This meal needs review before conversion."}
                              </small>
                            </>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <p className="v3-day-empty">No saved meals</p>
                  )}
                </article>
              );
            })}
          </section>
        ) : (
          <section className="v3-preview-empty">
            <span>7 days</span>
            <h2>No saved meals in this week</h2>
            <p>
              The preview does not fill open days or recommend recipes
              automatically.
            </p>
          </section>
        )}

        {preview.issues.length ? (
          <section
            className="v3-migration-issues"
            aria-labelledby="migration-issues-title"
          >
            <div>
              <p className="eyebrow">Needs your decision</p>
              <h2 id="migration-issues-title">
                Some original records stay unchanged.
              </h2>
              <p>
                They remain in the preview and exact recovery backup; nothing is
                rounded, filtered, or discarded.
              </p>
            </div>
            <ul>
              {preview.issues.map((issue) => (
                <li
                  key={
                    issue.entity === "meal-slot"
                      ? `${issue.legacySlotId}:${issue.code}`
                      : `${issue.pantryLotId}:${issue.code}`
                  }
                >
                  <strong>
                    {issue.entity === "meal-slot"
                      ? `${friendlyDate(issue.date)} · ${issue.meal}`
                      : `Pantry · ${issue.pantryLotId}`}
                  </strong>
                  <span>{issue.message}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section
          className="v3-capability-grid"
          aria-label="Planner availability"
        >
          <article>
            <span>Available now</span>
            <h3>Generated planning</h3>
            <p>
              Eligible private recipes use the bounded planner with portions,
              locks, skips, and safe regeneration.
            </p>
          </article>
          <article>
            <span>Available now</span>
            <h3>Batches, leftovers, and groceries</h3>
            <p>
              Shared batches produce one selection-aware grocery demand with
              visible uncertainty.
            </p>
          </article>
          <article>
            <span>Available now</span>
            <h3>Local plan saving</h3>
            <p>
              {usingCloudStorage() ? "Saved weeks belong to the selected kitchen." : "Accepted weeks remain private in this browser."} Pantry quantities
              are never automatically consumed.
            </p>
          </article>
        </section>

        <section className="v3-conversion-card">
          <div>
            <p className="eyebrow">Optional saved snapshot</p>
            <h2>Review before anything new is written.</h2>
            <p>
              Saving creates a separate v3 snapshot. It never replaces the
              original storage key, and the original planner remains the app
              default.
            </p>
          </div>
          {!reviewing ? (
            <button
              type="button"
              className="primary"
              onClick={() => {
                setReviewing(true);
                setCommitMessage(null);
              }}
            >
              Review conversion
            </button>
          ) : (
            <div className="v3-conversion-review">
              <dl>
                <div>
                  <dt>Converted</dt>
                  <dd>
                    {preview.summary.convertedMeals} compatible meal need
                    {preview.summary.convertedMeals === 1 ? "" : "s"}
                  </dd>
                </div>
                <div>
                  <dt>Preserved unchanged</dt>
                  <dd>
                    {preview.data.plan.length} original slots,{" "}
                    {Object.keys(preview.data.preferences).length} preferences,{" "}
                    {preview.data.pantry.length} pantry lots, and grocery checks
                  </dd>
                </div>
                <div>
                  <dt>Not created</dt>
                  <dd>
                    Cooking events, batches, allocations, leftovers, and tasks
                  </dd>
                </div>
                <div>
                  <dt>Recovery</dt>
                  <dd>
                    Complete v2 payload and {preview.summary.needsReview} review
                    item{preview.summary.needsReview === 1 ? "" : "s"}
                  </dd>
                </div>
              </dl>
              <button type="button" onClick={onDownloadBackup}>
                Download original data first
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />{" "}
                I reviewed what changes and understand the original planner
                remains authoritative.
              </label>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    setReviewing(false);
                    setConfirmed(false);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!confirmed}
                  onClick={save}
                >
                  {saved.data || saved.recoveryBackup
                    ? "Replace saved preview snapshot"
                    : "Save separate preview snapshot"}
                </button>
              </div>
            </div>
          )}
          {commitMessage ? (
            <p className="v3-commit-message" role="status">
              {commitMessage}
            </p>
          ) : null}
        </section>
      </details>
    </main>
  );
}

export function V3MigrationBlocked({
  error,
  canDownloadRaw,
  onExit,
  onDownloadRaw,
}: {
  error: string;
  canDownloadRaw: boolean;
  onExit: () => void;
  onDownloadRaw: () => void;
}) {
  return (
    <main className="content-page v3-preview-page">
      <section className="v3-preview-hero">
        <div>
          <p className="eyebrow">
            Optional planning preview · conversion blocked
          </p>
          <h1>Your original data comes first.</h1>
          <p>
            The stored planner could not be preserved as a validated v2 payload,
            so Recipe Lab will not create or replace a v3 snapshot.
          </p>
          <div className="v3-preview-actions">
            <button type="button" className="primary" onClick={onExit}>
              ← Return to original planner
            </button>
            {canDownloadRaw ? (
              <button type="button" onClick={onDownloadRaw}>
                Download raw recovery copy
              </button>
            ) : null}
          </div>
        </div>
        <aside aria-label="Migration blocked">
          <span>
            <strong>0</strong> records converted
          </span>
          <span>
            <strong>0</strong> v3 writes allowed
          </span>
          <span>
            <strong>1</strong> recovery action
          </span>
        </aside>
      </section>
      <section className="v3-preview-alert danger" role="alert">
        <div>
          <strong>Conversion is unavailable</strong>
          <span>{error}</span>
        </div>
      </section>
    </main>
  );
}
