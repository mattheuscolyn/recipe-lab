import { groceryQuantity } from '../domain/groceryDisplay'
import { estimateMealCalories } from '../domain/batchNutrition'
import { RecipeThumbnail } from './RecipeThumbnail';
import { activeCloudAccount, appStorage, usingCloudStorage } from '../cloud/storage'
import { readFeedbackRatings } from '../cloud/recipeFeedback'
import type { WeeklyOperations } from '../domain/weeklyOperations';
import { useEffect, useMemo, useRef, useState } from "react";
import { libraryIngredients as canonicalIngredients } from "../data/ingredientCatalog";
import {
  buildGenerateWeekPreviewRequest,
  initialPrepWindowSchema,
  suggestedMealSide,
  type InitialPrepWindow,
  generateWeekConfigurationFingerprint,
  previewCatalog,
  shiftIsoDate,
  type HouseholdVote,
  type MealKind,
  type MealOverride,
} from "../domain/generateWeekPreview";
import type { PantryAvailability } from "../domain/planningGroceryV3";
import type { PlanningRequest } from "../domain/generatorV3";
import { recentRecipeIds, type WeekDraft } from "../domain/weekGeneratorV3";
import { generateWeekDraftAsync } from "../domain/generateWeekDraftAsync";
import {
  emptyPersonalRecipeLibrary,
  inspectPersonalRecipeLibrary,
  personalIngredientCatalog,
} from "../domain/personalRecipesV3";
import { curatedRecipes, notePlanningSignals } from "../domain/recipeNotes";
import { combineMealVotes, eatingPreferences, loadEatingHistory, loadRecordedMealPreferences, loadHouseholdSettings, loadRecipeFeedback, saveHouseholdSettings } from "../domain/householdPlanning";
import { createBasketPricer, loadPackageOffers } from "../domain/basketPricing";
import { PackagePurchaseChoice } from "./PackagePurchaseChoice";
import { pinOtherMealChoices, preservedOtherMeals } from "../domain/savedWeekEdits";
import { MealFeedback } from "./MealFeedback";
import { HouseholdPrepReview } from "./HouseholdPrepReview";
import { PrepChecklist } from "./PrepChecklist";
import { applyHouseholdPrepReviews, loadPrepReviews, resolvePrepReviews } from "../domain/householdPrepReview";
import type { PersonalDataV3 } from "../domain/personalDataV3";
import { MealRecipeChoice } from "./MealRecipeChoice";
import {
  commitAcceptedWeekPlan,
  exportAcceptedWeekPlanBackup,
  reviewWeekDraftAcceptance,
  type AcceptanceReview,
  type AcceptedWeekPlanEnvelope,
} from "../domain/weekDraftAcceptanceV3";

const meals: MealKind[] = ["breakfast", "lunch", "dinner"];
const friendly = (
  date: string,
  options: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
  },
) =>
  new Intl.DateTimeFormat("en-US", options).format(
    new Date(`${date}T12:00:00.000Z`),
  );
const requirementKey = (date: string, meal: MealKind) => `${date}-${meal}`;
const blockerMessage = (code?: string) => {
  switch (code) {
    case "no-reviewed-stored-lunch": return "No reviewed lunch fits your office and storage settings. Review a recipe’s lunch suitability.";
    case "no-reviewed-lunch-fits-window": return "No reviewed lunch fits the available cooking and storage windows. Try an earlier prep window.";
    case "search-limit-exhausted": return "This meal could not be fitted around the other meals. Choose a recipe or adjust the prep window.";
    case "no-eligible-route": return "No recipe meets this meal’s settings and available cooking times.";
    case "cooking-conflict":
    case "cooking-window-capacity-exceeded": return "The available cooking time is already needed for other meals. Try a longer or earlier prep window.";
    case "office-suitability-review-required": return "Review this dish’s storage, reheating and office suitability before planning it for lunch.";
    case "office-assembly-not-allowed": return "This dish needs more assembly than your office lunch settings allow.";
    default: return "This meal conflicts with the current recipe or timing settings.";
  }
};
const serviceLabel = (service: WeekDraft["meals"][number]["service"]) =>
  service === "fresh"
    ? "Fresh"
    : service === "refrigerated-leftover"
      ? "Leftover"
      : service === "frozen-leftover"
        ? "Frozen"
        : "";

type Result = {
  request: PlanningRequest;
  draft: WeekDraft;
  configurationFingerprint: string;
};

export function GenerateWeekExperience({
  weekStart,
  timeZone,
  pantry,
  onWeekChange,
  onManageRecipes,
  currentPersonalData,
  acceptedPlan,
  onAccepted,
  householdPreferences,
  feedbackRevision = 0,
  actualMeals,
}: {
  weekStart: string;
  timeZone: string;
  pantry: PantryAvailability[];
  onWeekChange: (week: string) => void;
  onManageRecipes?: () => void;
  currentPersonalData?: PersonalDataV3;
  acceptedPlan?: AcceptedWeekPlanEnvelope | null;
  onAccepted?: (envelope: AcceptedWeekPlanEnvelope) => void;
  householdPreferences?: PersonalDataV3['preferences'];
  feedbackRevision?: number;
  actualMeals?: WeeklyOperations["eaten"];
}) {
  const mode = "real" as const;
  const [settings] = useState(loadHouseholdSettings);
  const [includedMeals, setIncludedMeals] = useState<Record<MealKind, boolean>>(
    settings.includedMeals,
  );
  const [portions, setPortions] = useState(settings.portions);
  const [sundayPrep, setSundayPrep] = useState(settings.sundayPrep);
  const [prepByWeek, setPrepByWeek] = useState<Record<string, InitialPrepWindow | undefined>>({});
  const initialPrepWindow = prepByWeek[weekStart];
  const setInitialPrepWindow = (window: InitialPrepWindow | undefined) => setPrepByWeek((previous) => ({ ...previous, [weekStart]: window }));
  const initialPrepValid = !initialPrepWindow || initialPrepWindowSchema.safeParse(initialPrepWindow).success;
  const [officeLunches, setOfficeLunches] = useState(settings.officeLunches);
  const [cookLunchAtHome, setCookLunchAtHome] = useState(settings.cookLunchAtHome);
  const [allowOfficeRice, setAllowOfficeRice] = useState(settings.allowOfficeRice);
  const [allowOfficeAssembly, setAllowOfficeAssembly] = useState(settings.allowOfficeAssembly);
  const [costPriority, setCostPriority] = useState(settings.costPriority);
  const [prepReviews, setPrepReviews] = useState(loadPrepReviews);
  const [maxDinnerActiveMinutes, setMaxDinnerActiveMinutes] = useState(settings.maxDinnerActiveMinutes);
  const [lunchDays, setLunchDays] = useState(settings.lunchDays);
  const [dinnerDays, setDinnerDays] = useState(settings.dinnerDays);
  const [lookbackDays, setLookbackDays] = useState(settings.lookbackDays);
  const [overrides, setOverrides] = useState<Record<string, MealOverride>>({});
  const [showSkipped, setShowSkipped] = useState(false);
  const [packageChoices, setPackageChoices] = useState<Record<string, string>>({});
  const prepControl = useRef<HTMLInputElement>(null);
  const [avoidedRecipeIds, setAvoidedRecipeIds] = useState(settings.avoidedRecipeIds);
  const [preferredRecipeIds, setPreferredRecipeIds] = useState(settings.preferredRecipeIds);
  const [householdVotes, setHouseholdVotes] = useState<
    Record<string, { personA: HouseholdVote; personB: HouseholdVote }>
  >(settings.householdVotes);
  useEffect(() => {
    try { saveHouseholdSettings({ includedMeals, portions, sundayPrep, officeLunches, cookLunchAtHome, allowOfficeRice, allowOfficeAssembly, costPriority, maxDinnerActiveMinutes, lunchDays, dinnerDays, lookbackDays, avoidedRecipeIds, preferredRecipeIds, householdVotes }); }
    catch { /* The planner remains usable in the current tab if browser storage is unavailable. */ }
  }, [includedMeals, portions, sundayPrep, officeLunches, cookLunchAtHome, allowOfficeRice, allowOfficeAssembly, costPriority, maxDinnerActiveMinutes, lunchDays, dinnerDays, lookbackDays, avoidedRecipeIds, preferredRecipeIds, householdVotes]);
  const [draftFeedbackRevision, setDraftFeedbackRevision] = useState(0);
  const history = useMemo(() => ({ revision: feedbackRevision + draftFeedbackRevision, meals: loadEatingHistory(actualMeals), feedback: loadRecipeFeedback(), actual: loadRecordedMealPreferences(actualMeals) }), [feedbackRevision, draftFeedbackRevision, actualMeals]);
  const [result, setResult] = useState<Result | null>(null);
  const [generating, setGenerating] = useState(false);
  const draftHeading = useRef<HTMLHeadingElement>(null);
  const focusNextDraft = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const returnToReviewButton = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [acceptanceReview, setAcceptanceReview] =
    useState<AcceptanceReview | null>(null);
  const [acceptanceMessage, setAcceptanceMessage] = useState<string | null>(
    null,
  );
  const [confirmReplace, setConfirmReplace] = useState(false);
  useEffect(() => {
    if (!result || !focusNextDraft.current) return;
    focusNextDraft.current = false;
    draftHeading.current?.focus();
  }, [result]);
  useEffect(() => {
    if (acceptanceReview) reviewHeading.current?.focus();
    else if (returnToReviewButton.current) {
      returnToReviewButton.current = false;
      reviewButton.current?.focus();
    }
  }, [acceptanceReview]);
  const [personalLoad] = useState(() =>
    inspectPersonalRecipeLibrary(appStorage()),
  );
  const [personalLibrary] = useState(
    () => personalLoad.library ?? emptyPersonalRecipeLibrary(),
  );
  const personalRecipes = useMemo(
    () => curatedRecipes(personalLibrary),
    [personalLibrary],
  );
  const resolvedPrepReviews = useMemo(() => resolvePrepReviews(personalLibrary, prepReviews), [personalLibrary, prepReviews]);
  const reviewedPrep = useMemo(() => applyHouseholdPrepReviews(personalRecipes, resolvedPrepReviews), [personalRecipes, resolvedPrepReviews]);
  const ingredients = useMemo(
    () => personalIngredientCatalog(personalLibrary, canonicalIngredients),
    [personalLibrary],
  );
  const catalog = useMemo(
    () => previewCatalog(mode, personalRecipes),
    [mode, personalRecipes],
  );
  const dates = useMemo(
    () =>
      Array.from({ length: 7 }, (_, index) => shiftIsoDate(weekStart, index)),
    [weekStart],
  );

  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const [recipeRatings, setRecipeRatings] = useState<Record<string, number> | null>(null);
  const configuration = (
    nextOverrides = overrides,
    currentRatings = recipeRatings,
  ) => {
    const notes = notePlanningSignals(appStorage(), activeCloudAccount()?.user);
    return {
    weekStart,
    timeZone,
    mode,
    includedMeals,
    portions,
    sundayPrep,
    initialPrepWindow,
    maxDinnerActiveMinutes,
    officeLunches,
    cookLunchAtHome,
    avoidedRecipeIds,
    preferredRecipeIds: [...new Set([...preferredRecipeIds, ...history.actual.makeAgain, ...notes.makeAgain])],
    householdVotes: combineMealVotes(householdVotes, history.actual),
    lunchDays,
    dinnerDays,
    recentLookbackDays: lookbackDays,
    historyAsOf: today,
    recentMeals: [...history.meals, ...notes.recentMeals],
    ratings: {
      ...eatingPreferences(history.meals, Object.fromEntries(Object.entries(householdPreferences ?? currentPersonalData?.preferences ?? {}).map(([id, preference]) => [id, preference.personalRating])), []),
      ...Object.fromEntries(Object.entries(history.actual.byRecipe).flatMap(([id, opinions]) => {
        const scores = Object.values(opinions);
        return scores.length ? [[id, Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length)]] : [];
      })),
      ...(currentRatings ?? notes.ratings),
      ...Object.fromEntries(history.feedback.disliked.map((id) => [id, 1])),
    },
    notForLunch: [...new Set([...history.feedback.notForLunch, ...history.actual.notForLunch, ...notes.notForLunch, ...reviewedPrep.excludedLunchIds])],
    allowOfficeRice,
    allowOfficeAssembly,
    costPriority,
    prices: loadPackageOffers(ingredients),
    overrides: nextOverrides,
    pantry,
    personalRecipes: reviewedPrep.recipes.map((recipe) => notes.notForPrep.includes(recipe.identity.recipeId) ? personalRecipes.find(({ identity }) => identity.recipeId === recipe.identity.recipeId)! : recipe),
    personalAssessments: reviewedPrep.assessments.filter(({ recipeId }) => !notes.notForPrep.includes(recipeId)),
    };
  };
  const generate = (
    nextOverrides = overrides,
    targetedMealId?: string,
    savedOverrides = nextOverrides,
  ) => {
    setGenerating(true);
    setError(null);
    window.setTimeout(async () => {
      try {
        const latestRatings = usingCloudStorage() ? await readFeedbackRatings() : null;
        setRecipeRatings(latestRatings);
        const nextConfiguration = configuration(nextOverrides, latestRatings);
        // Start new current and future drafts from available time.
        const earliestCookingStart = nextConfiguration.historyAsOf &&
            shiftIsoDate(weekStart, 6) >= nextConfiguration.historyAsOf
          ? new Date().toISOString()
          : undefined;
        const request = buildGenerateWeekPreviewRequest({ ...nextConfiguration, earliestCookingStart });
        const savedConfiguration = savedOverrides === nextOverrides ? nextConfiguration : configuration(savedOverrides, latestRatings);
        const draft = await generateWeekDraftAsync({
          request: targetedMealId && result ? pinOtherMealChoices(request, result.draft, targetedMealId) : request,
          ingredients,
          options: {
            maxSearchNodes: 12_000,
            maxOptionsPerRequirement: 10,
            maxCompleteSolutions: 48,
            maxRoutes: 1200,
            maxPrepWindowsPerRoute: 1,
            maxStoredMealsPerBatch: 4,
          },
        });
        if (targetedMealId && result && (!preservedOtherMeals(result.draft, draft, targetedMealId) || (nextOverrides[targetedMealId.replace(/^meal-requirement-/, "")]?.skipped !== true && !draft.meals.some((meal) => meal.mealRequirementId === targetedMealId && meal.status === "planned")))) {
          throw new Error("No feasible change keeps the other meals. Your draft is unchanged.");
        }
        if (targetedMealId) setOverrides(savedOverrides);
        focusNextDraft.current = !targetedMealId;
        setResult({
          request: savedOverrides === nextOverrides ? request : buildGenerateWeekPreviewRequest({ ...savedConfiguration, earliestCookingStart }),
          draft,
          configurationFingerprint:
            generateWeekConfigurationFingerprint(savedConfiguration),
        });
        setAcceptanceReview(null);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "The draft could not be generated.",
        );
      } finally {
        setGenerating(false);
      }
    }, 0);
  };

  const updateMeal = (
    date: string,
    meal: MealKind,
    patch: MealOverride,
    regenerate = false,
  ) => {
    const key = requirementKey(date, meal);
    const next = { ...overrides, [key]: { ...overrides[key], ...patch } };
    if (regenerate) generate(next, `meal-requirement-${key}`);
    else setOverrides(next);
  };
  const visibleResult =
    result?.request.horizon.start === weekStart &&
    result.request.requestId.includes(`-${mode}-`)
      ? result
      : null;
  const configurationStale = Boolean(
    visibleResult &&
      visibleResult.configurationFingerprint !==
        generateWeekConfigurationFingerprint(configuration()),
  );
  const recipeById = new Map(
    (visibleResult?.request.recipeSnapshot ?? catalog.recipes).map((recipe) => [
      recipe.identity.recipeId,
      recipe,
    ]),
  );
  const draft = visibleResult?.draft ?? null;
  const costs = draft && visibleResult ? createBasketPricer(ingredients, visibleResult.request.prices ?? [], {
    costPriority: visibleResult.request.costPriority, recipes: visibleResult.request.recipeSnapshot, choices: packageChoices,
  })(draft.groceryDemand) : null;
  const recent = visibleResult ? recentRecipeIds(visibleResult.request) : new Set<string>();
  const recentBatches = draft?.selectedRoutes.filter(({ recipeId }) => recent.has(recipeId)).length ?? 0;
  const plannedPortions = draft?.meals.reduce((sum, meal) => sum + (meal.status === "planned" ? meal.requestedPortions : 0), 0) ?? 0;
  const planned =
    draft?.meals.filter(({ status }) => status === "planned").length ?? 0;
  const required =
    draft?.meals.filter(({ status }) => status !== "skipped").length ?? 0;
  const unresolvedLines = costs?.unknownQuantities ?? 0;
  const missingPrices = costs?.missingPrices ?? 0;
  const shoppingReady = !unresolvedLines && !draft?.groceryDemand.uncertainties.length;
  const pantryApplied =
    draft?.groceryDemand.lines.reduce(
      (sum, line) => sum + line.pantry.applied,
      0,
    ) ?? 0;
  const reviewAcceptance = () => {
    if (!visibleResult || !currentPersonalData || configurationStale) return;
    setAcceptanceReview(
      reviewWeekDraftAcceptance({
        mode,
        request: { ...visibleResult.request, packageChoices },
        draft: visibleResult.draft,
        current: currentPersonalData,
        acceptedAt: new Date().toISOString(),
        confirmReplaceProspective: confirmReplace,
      }),
    );
  };
  const downloadAcceptanceBackup = () => {
    if (!acceptanceReview?.candidate) return;
    const url = URL.createObjectURL(
      new Blob([exportAcceptedWeekPlanBackup(acceptanceReview.candidate)], {
        type: "application/json",
      }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `recipe-lab-generated-plan-${weekStart}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const acceptWeek = () => {
    if (!acceptanceReview?.candidate) return;
    const saved = commitAcceptedWeekPlan(
      appStorage(),
      acceptanceReview.candidate,
      {
        expectedFingerprint: acceptedPlan?.fingerprint ?? null,
        activationEnabled: true,
      },
    );
    setAcceptanceMessage(
      saved.persisted
        ? "Week saved. Your calendar and grocery list are ready."
        : saved.error,
    );
    if (saved.envelope) onAccepted?.(saved.envelope);
  };

  const hasMealDays = includedMeals.breakfast || (includedMeals.lunch && lunchDays.length > 0) || (includedMeals.dinner && dinnerDays.length > 0);
  const generateDisabledReason = !catalog.personalEligibleCount
    ? "Add and enable a recipe in My Recipes to get started."
    : !hasMealDays ? "Select a meal and at least one day to plan." : !initialPrepValid ? "Choose a date and an end time after the prep start." : null;

  return (
    <section className="generate-week" aria-label="Plan a week">
      <div className="generate-config">
        <div className="config-week">
          <span className="sr-only">Selected week</span>
          <button
            type="button"
            aria-label="Previous generator week"
            onClick={() => {
              setResult(null);
              setOverrides({});
              setPackageChoices({});
              onWeekChange(shiftIsoDate(weekStart, -7));
            }}
          >
            ←
          </button>
          <strong>
            {friendly(weekStart, { month: "short", day: "numeric" })}–
            {friendly(dates[6], { month: "short", day: "numeric" })}
          </strong>
          <button
            type="button"
            aria-label="Next generator week"
            onClick={() => {
              setResult(null);
              setOverrides({});
              setPackageChoices({});
              onWeekChange(shiftIsoDate(weekStart, 7));
            }}
          >
            →
          </button>
        </div>
        <fieldset className="meal-fields">
          <legend>Meals and portions</legend>
          <div className="meal-options">
            {meals.map((meal) => (
              <div className="meal-option" key={meal}>
                <label className="meal-toggle"><input
                  type="checkbox"
                  checked={includedMeals[meal]}
                  onChange={(event) =>
                    setIncludedMeals((current) => ({
                      ...current,
                      [meal]: event.target.checked,
                    }))
                  }
                />
                <span>{meal}</span></label>
                <input
                  aria-label={`${meal} default portions`}
                  type="number"
                  min="1"
                  max="12"
                  value={portions[meal]}
                  onChange={(event) =>
                    setPortions((current) => ({
                      ...current,
                      [meal]: Math.min(12, Math.max(1, Math.round(Number(event.target.value) || 1))),
                    }))
                  }
                />
              </div>
            ))}
          </div>
        </fieldset>
        <fieldset className="cooking-fields">
          <legend>Cooking preferences</legend>
          <div className="cooking-options">
            <label>
              <input
                type="checkbox"
                checked={sundayPrep && !initialPrepWindow}
                disabled={Boolean(initialPrepWindow)}
                onChange={(event) => setSundayPrep(event.target.checked)}
              />
              <span>Sunday meal prep</span>
            </label>
            <label>
              <input ref={prepControl} type="checkbox" checked={Boolean(initialPrepWindow)} onChange={(event) => setInitialPrepWindow(event.target.checked
                ? { date: today > weekStart ? today : weekStart, start: '17:00', end: '18:00' } : undefined)}/>
              <span>Set initial prep window</span>
            </label>
            {initialPrepWindow && <div className="initial-prep-fields">
              <label>Prep date <input type="date" value={initialPrepWindow.date} onChange={(event) => setInitialPrepWindow({ ...initialPrepWindow, date: event.target.value })}/></label>
              <label>Prep start <input type="time" value={initialPrepWindow.start} onChange={(event) => setInitialPrepWindow({ ...initialPrepWindow, start: event.target.value })}/></label>
              <label>Prep end <input type="time" value={initialPrepWindow.end} onChange={(event) => setInitialPrepWindow({ ...initialPrepWindow, end: event.target.value })}/></label>
              <p className="field-hint">Times are in your planner’s time zone. Choose a morning here if you want morning prep.</p>
            </div>}
            <label>
              <input
                type="checkbox"
                checked={officeLunches}
                onChange={(event) => setOfficeLunches(event.target.checked)}
              />
              <span>Office-safe lunches</span>
            </label>
            <label>Grocery cost priority <select value={costPriority} onChange={(event) => setCostPriority(event.target.value as typeof costPriority)}><option value="low">Taste and convenience first</option><option value="balanced">Balanced</option><option value="high">Save more</option></select></label>
            <label>
              <span>Dinner hands-on limit</span>
              <select
                aria-label="Dinner hands-on limit"
                value={maxDinnerActiveMinutes}
                onChange={(event) =>
                  setMaxDinnerActiveMinutes(Number(event.target.value))
                }
              >
                <option value="25">25 min</option>
                <option value="45">45 min</option>
                <option value="60">60 min</option>
              </select>
            </label>
          </div>
        </fieldset>
        <details className="planner-option advanced-options">
          <summary>More planning preferences</summary>
          <div className="advanced-options-content">
            <details className="planner-option">
              <summary>Meal days and recent meals</summary>
              <label>Recent-meal lookback (days) <input type="number" min="0" max="180" value={lookbackDays} onChange={(event) => setLookbackDays(Math.min(180, Math.max(0, Math.round(Number(event.target.value) || 0))))}/></label>
              {([["Lunch", lunchDays, setLunchDays], ["Dinner", dinnerDays, setDinnerDays]] as const).map(([label, selected, setDays]) => <fieldset key={label}><legend>{label} days</legend>{dates.map((date, index) => <label key={index}><input type="checkbox" checked={selected.includes(index)} onChange={(event) => setDays((days) => event.target.checked ? [...days, index] : days.filter((day) => day !== index))}/>{friendly(date, { weekday: "short" })}</label>)}</fieldset>)}
            </details>
            <details className="planner-option">
              <summary>Lunch and prep settings</summary>
              <div className="cooking-options">
              {!officeLunches ? <label><input type="checkbox" checked={cookLunchAtHome} onChange={(event) => setCookLunchAtHome(event.target.checked)}/><span>Cook fresh lunches at home</span></label> : null}
              {officeLunches ? <>
                <label><input type="checkbox" checked={allowOfficeRice} onChange={(event) => setAllowOfficeRice(event.target.checked)}/> Allow reviewed rice lunches</label>
                <label><input type="checkbox" checked={allowOfficeAssembly} onChange={(event) => setAllowOfficeAssembly(event.target.checked)}/> Allow simple assembly at the office</label>
              </> : null}
              </div>
              {includedMeals.lunch && officeLunches && !reviewedPrep.assessments.length ? <p className="field-hint">For office lunches, review how each dish can be stored and served at work.</p> : null}
              <HouseholdPrepReview recipes={personalRecipes} effectiveReviews={resolvedPrepReviews} onSaved={(reviews) => { setPrepReviews(reviews); setAcceptanceReview(null); }}/>
            </details>
            <details className="planner-option">
              <summary>Household tastes and exclusions</summary>
              <div className="recipe-preference-grid">
                {catalog.recipes.map((recipe) => {
                  const votes = householdVotes[recipe.identity.recipeId] ?? {
                    personA: "unknown" as const,
                    personB: "unknown" as const,
                  };
                  return (
                    <div key={recipe.identity.recipeId}>
                      <strong>
                        {recipe.identity.emoji} {recipe.identity.title}
                      </strong>
                      <label>
                        Person A
                        <select
                          aria-label={`${recipe.identity.title} Person A preference`}
                          value={votes.personA}
                          onChange={(event) =>
                            setHouseholdVotes((current) => ({
                              ...current,
                              [recipe.identity.recipeId]: {
                                ...votes,
                                personA: event.target.value as HouseholdVote,
                              },
                            }))
                          }
                        >
                          <option value="unknown">Unknown</option>
                          <option value="like">Likes</option>
                          <option value="dislike">Dislikes</option>
                        </select>
                      </label>
                      <label>
                        Person B
                        <select
                          aria-label={`${recipe.identity.title} Person B preference`}
                          value={votes.personB}
                          onChange={(event) =>
                            setHouseholdVotes((current) => ({
                              ...current,
                              [recipe.identity.recipeId]: {
                                ...votes,
                                personB: event.target.value as HouseholdVote,
                              },
                            }))
                          }
                        >
                          <option value="unknown">Unknown</option>
                          <option value="like">Likes</option>
                          <option value="dislike">Dislikes</option>
                        </select>
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={preferredRecipeIds.includes(
                            recipe.identity.recipeId,
                          )}
                          onChange={(event) =>
                            setPreferredRecipeIds((current) =>
                              event.target.checked
                                ? [...current, recipe.identity.recipeId]
                                : current.filter(
                                    (id) => id !== recipe.identity.recipeId,
                                  ),
                            )
                          }
                        />{" "}
                        Prefer
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={avoidedRecipeIds.includes(
                            recipe.identity.recipeId,
                          )}
                          onChange={(event) =>
                            setAvoidedRecipeIds((current) =>
                              event.target.checked
                                ? [...current, recipe.identity.recipeId]
                                : current.filter(
                                    (id) => id !== recipe.identity.recipeId,
                                  ),
                            )
                          }
                        />{" "}
                        Hard avoid
                      </label>
                    </div>
                  );
                })}
              </div>
            </details>
          </div>
        </details>
      </div>

      <div className="planner-submit">
        <div className="collection-summary">
          <strong>Planning recipes</strong>
          <span>{catalog.personalEligibleCount} {catalog.personalEligibleCount === 1 ? "recipe available" : "recipes available"}</span>
          {onManageRecipes ? <a className="inline-action" href="#my-recipes" onClick={(event) => { event.preventDefault(); onManageRecipes(); }}>Manage recipes →</a> : null}
          {personalLoad.error ? <span className="field-hint">Open My Recipes to recover your library.</span> : null}
        </div>
        <div className="generate-controls">
          <button type="button" className="primary generate-primary-action" disabled={generating || Boolean(generateDisabledReason)} aria-describedby={generateDisabledReason ? "generate-help" : undefined} onClick={() => generate()}>
            {generating ? "Building your week…" : "Generate my week"}
          </button>
          {generateDisabledReason ? <p id="generate-help" className="field-hint">{generateDisabledReason}</p> : null}
        </div>
      </div>
      {generating ? <p role="status" className="sr-only">Building your week…</p> : null}

      {error ? (
        <div className="v3-preview-alert danger" role="alert">
          <div>
            <strong>Couldn’t generate this week</strong>
            <span>{error}</span>
          </div>
        </div>
      ) : null}
      {configurationStale ? (
        <div className="v3-preview-alert warning" role="status">
          <div>
            <strong>Draft settings changed</strong>
            <span>
              Generate again to apply your new settings to the calendar and grocery list.
            </span>
          </div>
          <button type="button" onClick={() => generate()}>
            Regenerate now
          </button>
        </div>
      ) : null}
      {draft && visibleResult ? (
        <>
          <div className="draft-heading-row">
            <h2 className="draft-heading" tabIndex={-1} ref={draftHeading}>Review your week</h2>
            <a className="inline-action" href="#generated-acceptance-title">Save plan</a>
          </div>
          <div
            className={`draft-summary ${draft.status}`}
            aria-label="Generated draft summary"
          >
            <div>
              <span>Meal coverage</span>
              <strong>
                {planned}/{required}
              </strong>
            </div>
            <div>
              <span>Dinner variety</span>
              <strong>{draft.score.distinctDinners}</strong>
            </div>
            <div>
              <span>Cook sessions</span>
              <strong>{draft.cookEvents.length}</strong>
            </div>
            <div>
              <span>Shopping</span>
              <strong>{shoppingReady ? "Ready" : "Review"}</strong>
            </div>
            <p>
              {draft.score.activeCookingMinutes} minutes hands-on ·{" "}
              {
                draft.meals.filter(
                  ({ service }) => service && service !== "fresh",
                ).length
              }{" "}
              stored meal
              {draft.meals.filter(
                ({ service }) => service && service !== "fresh",
              ).length === 1
                ? ""
                : "s"}{" "}
            </p>
            {draft.score.plannedRemainder > 1e-9 && <p>Some cooked food is unallocated. See the prep checklist for batch amounts and handling.</p>}
            {costs?.priced ? <p>{costs.unpriced || required > planned ? "Known-price subtotal" : "Estimated checkout"} ${costs.checkout.toFixed(2)} after pantry{!costs.unpriced && required === planned && plannedPortions ? ` · $${(costs.checkout / plannedPortions).toFixed(2)} per portion` : ""}.</p> : costs?.unpriced ? <p>No usable prices for this draft.</p> : null}
            {costs?.priced ? <p>From observed prices: ${costs.checkoutBySource.observed.toFixed(2)} · From sample estimates: ${costs.checkoutBySource.sample.toFixed(2)}{costs.checkoutBySource.imported ? ` · Other recorded prices: $${costs.checkoutBySource.imported.toFixed(2)}` : ""}.</p> : null}
            <p>{draft.groceryDemand.lines.filter((line) => line.pantry.applied > 0).length} grocery lines use pantry stock · {recentBatches} selections repeat a recipe from the last {visibleResult?.request.recentLookbackDays ?? 28} days.</p>
          </div>
          <div
            className={`shopping-readiness ${shoppingReady ? "ready" : "review"}`}
          >
            <strong>
              {draft.status === "complete"
                ? "Meal plan complete"
                : "Meal plan incomplete"}
            </strong>
            <span>
              {required - planned} open meals · {unresolvedLines} grocery quantities to review · {missingPrices} missing prices
            </span>
          </div>
          <section
            className="generated-week"
            aria-label="Generated meal calendar"
          >
            {dates.filter((date) => showSkipped || draft.meals.some((item) => item.date === date && item.status !== "skipped")).map((date) => (
              <article key={date}>
                <header>
                  <span>{friendly(date, { weekday: "short" })}</span>
                  <strong>
                    {friendly(date, { month: "short", day: "numeric" })}
                  </strong>
                </header>
                {meals.map((meal) => {
                  const item = draft.meals.find(
                    (candidate) =>
                      candidate.date === date && candidate.meal === meal,
                  )!;
                  if (item.status === "skipped" && !showSkipped) return null;
                  const recipe = item.recipeId
                    ? recipeById.get(item.recipeId)
                    : null;
                  const side = recipe && suggestedMealSide(recipe);
                  const override = overrides[requirementKey(date, meal)] ?? {};
                  const estimate = estimateMealCalories(recipe, item, draft, currentPersonalData);
                  return (
                    <div className={`generated-meal ${item.status}`} key={meal}>
                      <div>
                        <span>{meal}</span>
                        {override.lockedRecipeId ? (
                          <b>Locked</b>
                        ) : item.service ? (
                          <b>{serviceLabel(item.service)}</b>
                        ) : null}
                      </div>
                      {item.status === "skipped" ? (
                        <>
                          <strong>Intentionally skipped</strong>
                          <button
                            type="button"
                            onClick={() =>
                              updateMeal(date, meal, { skipped: false }, true)
                            }
                          >
                            Restore
                          </button>
                        </>
                      ) : item.status === "unmet" ? (
                        <>
                          <strong>Unfilled</strong>
                          <small>
                            {blockerMessage(draft.unmetRequirements.find(({ mealRequirementId }) =>
                              mealRequirementId === item.mealRequirementId)?.blockers[0]?.code)}
                          </small>
                          {meal === "lunch" && <button type="button" onClick={() => {
                            const control = prepControl.current;
                            const disclosure = control?.closest("details");
                            if (disclosure) disclosure.open = true;
                            control?.focus();
                          }}>Adjust prep window</button>}
                          {!override.lockedRecipeId && <MealRecipeChoice label={`${date} ${meal}`} meal={meal} recipes={visibleResult.request.recipeSnapshot}
                            onChoose={(recipeId) => generate({ ...overrides, [requirementKey(date, meal)]: { ...override, lockedRecipeId: recipeId } }, item.mealRequirementId, overrides)}/>}
                          <button
                            type="button"
                            onClick={() =>
                              updateMeal(date, meal, { skipped: true }, true)
                            }
                          >
                            Skip
                          </button>
                        </>
                      ) : (
                        <>
                          <strong>
                            {recipe ? <RecipeThumbnail recipeId={recipe.identity.recipeId}/> : null} {recipe?.identity.title}
                          </strong>
                          <small>
                            {item.requestedPortions} portion
                            {item.requestedPortions === 1 ? "" : "s"} ·{" "}
                            {serviceLabel(item.service)}
                          </small>
                          <small>{estimate ? `≈${Math.round(estimate.kcal)} kcal for this meal${estimate.inferred ? " · inferred nutrition basis" : ""}` : "Meal calories unavailable"}</small>
                          {side && <small>Optional side for a heartier meal: {side}.</small>}
                          {item.recipeId ? <MealFeedback key={item.recipeId} mealId={item.mealRequirementId} recipeId={item.recipeId} onChange={() => setDraftFeedbackRevision((revision) => revision + 1)}/> : null}
                          <div className="generated-actions">
                            <details><summary>More actions</summary><button
                              type="button"
                              aria-pressed={Boolean(override.lockedRecipeId)}
                              onClick={() =>
                                updateMeal(date, meal, {
                                  lockedRecipeId: override.lockedRecipeId
                                    ? null
                                    : item.recipeId,
                                }, true)
                              }
                            >
                              {override.lockedRecipeId ? "Unlock" : "Lock"}
                            </button></details>
                            <button
                              type="button"
                              disabled={Boolean(override.lockedRecipeId)}
                              onClick={() =>
                                updateMeal(
                                  date,
                                  meal,
                                  {
                                    avoidRecipeIds: [
                                      ...new Set([
                                        ...(override.avoidRecipeIds ?? []),
                                        item.recipeId!,
                                      ]),
                                    ],
                                    lockedRecipeId: null,
                                  },
                                  true,
                                )
                              }
                            >
                              Swap
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(override.lockedRecipeId)}
                              onClick={() =>
                                updateMeal(
                                  date,
                                  meal,
                                  { skipped: true, lockedRecipeId: null },
                                  true,
                                )
                              }
                            >
                              Skip
                            </button>
                          </div>
                        </>
                      )}
                      {item.status !== "skipped" ? (
                        <label className="portion-edit">
                          Portions{" "}
                          <input
                            aria-label={`${date} ${meal} portions`}
                            type="number"
                            disabled={Boolean(override.lockedRecipeId)}
                            min="1"
                            max="12"
                            value={override.portions ?? item.requestedPortions}
                            onChange={(event) =>
                              updateMeal(date, meal, {
                                portions: Math.max(
                                  1,
                                  Number(event.target.value) || 1,
                                ),
                              })
                            }
                          />
                        </label>
                      ) : null}
                    </div>
                  );
                })}
              </article>
            ))}
          </section>
          <label className="show-skipped"><input type="checkbox" checked={showSkipped} onChange={(event) => setShowSkipped(event.target.checked)}/> Show skipped meals</label>
          {draft.cookEvents.length ? <PrepChecklist request={visibleResult.request} draft={draft}/> : null}
          <details className="planning-details" id="draft-groceries">
          <summary>View draft grocery list and cooking details</summary>
          <div className="draft-details">
            <section>
              <p className="eyebrow">Cooking schedule</p>
              <h3>
                {draft.batches.length} actual batch
                {draft.batches.length === 1 ? "" : "es"}
              </h3>
              {draft.selectedRoutes
                .filter(({ cookingStartsAt }) => cookingStartsAt)
                .map((route) => (
                  <article key={route.routeId}>
                    <strong>
                      {recipeById.get(route.recipeId)?.identity.title}
                    </strong>
                    <span>
                      {new Intl.DateTimeFormat("en-US", {
                        timeZone,
                        weekday: "short",
                        hour: "numeric",
                        minute: "2-digit",
                      }).format(new Date(route.cookingStartsAt!))}{" "}
                      · {route.activeMinutes} min hands-on
                    </span>
                    <small>
                      Supplies {route.mealRequirementIds.length} meal
                      {route.mealRequirementIds.length === 1 ? "" : "s"} ·{" "}
                      {route.pattern.replaceAll("-", " ")}
                    </small>
                  </article>
                ))}
            </section>
            <section>
              <p className="eyebrow">Consolidated grocery list</p>
              <h3>
                {draft.groceryDemand.lines.length} ingredient line
                {draft.groceryDemand.lines.length === 1 ? "" : "s"}
              </h3>
              {draft.groceryDemand.lines.map((line) => {
                const key = `${line.canonicalIngredientId}:${line.variantId}`;
                const selection = costs?.selections.get(key);
                return (
                <article
                  className={line.unresolved ? "unresolved" : ""}
                  key={`${line.canonicalIngredientId}:${line.variantId}`}
                >
                  <strong>
                    {line.name} · {line.variant}
                  </strong>
                  <span>
                    {line.pantry.toBuy === null
                      ? `${groceryQuantity(line.canonicalIngredientId, line.pantry.knownToBuy, line.unit, line.contributions.some(({ approximate }) => approximate))} known + unresolved`
                      : `${groceryQuantity(line.canonicalIngredientId, line.pantry.toBuy, line.unit, line.contributions.some(({ approximate }) => approximate))} to buy`}
                  </span>
                  <small>
                    {line.pantry.applied
                      ? `${groceryQuantity(line.canonicalIngredientId, line.pantry.applied, line.unit, line.contributions.some(({ approximate }) => approximate))} deducted from pantry · `
                      : ""}
                    {line.contributions.length} batch contribution
                    {line.contributions.length === 1 ? "" : "s"}
                  </small>
                  {selection ? <PackagePurchaseChoice name={`${line.name} ${line.variant}`} selection={selection} onChoose={(value) => {
                    setPackageChoices((current) => ({ ...current, [key]: value }));
                    setAcceptanceReview(null);
                  }}/> : null}
                </article>
              )})}
              {pantryApplied ? (
                <p className="pantry-credit">
                  Pantry offsets are estimates only; nothing was consumed.
                </p>
              ) : null}
            </section>
          </div>
          <details className="why-plan">
            <summary>Why these recipes were chosen</summary>
            <div>
              <p className="eyebrow">Why this draft</p>
              <h3>Recommendations stay explainable.</h3>
              <p>
                Completion and household acceptability come first, followed by
                dinner variety, practical batch reuse, effort, pantry reuse, and
                waste. Unknown preferences receive no bonus.
              </p>
            </div>
            <div>
              {draft.selectedRoutes.map((route) => (
                <article key={route.routeId}>
                  <strong>
                    {recipeById.get(route.recipeId)?.identity.title}
                  </strong>
                  <span>{route.explanations.join(" ")}</span>
                </article>
              ))}
              {draft.rejectedAlternatives.length ? (
                <details>
                  <summary>
                    {draft.rejectedAlternatives.length} rejected or
                    review-needed alternatives sampled
                  </summary>
                  <ul>
                    {[
                      ...new Set(
                        draft.rejectedAlternatives.flatMap(({ reasons }) =>
                          reasons.map(({ message }) => message),
                        ),
                      ),
                    ]
                      .slice(0, 8)
                      .map((message) => (
                        <li key={message}>{message}</li>
                      ))}
                  </ul>
                </details>
              ) : null}
            </div>
          </details>
          </details>
          {draft.unmetRequirements.length ? (
            <section className="unmet-panel">
              <p className="eyebrow">Why slots remain open</p>
              <h3>
                {draft.unmetRequirements.length} meal
                {draft.unmetRequirements.length === 1 ? "" : "s"} need a
                decision
              </h3>
              <ul>
                {draft.unmetRequirements.map((item) => (
                  <li key={item.mealRequirementId}>
                    <strong>
                      {item.mealRequirementId
                        .replace("meal-requirement-", "")
                        .replaceAll("-", " ")}
                    </strong>
                    <span>
                      {item.blockers
                        .slice(0, 3)
                        .map(
                          ({ code }) => blockerMessage(code),
                        )
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section
            className="v3-conversion-card generated-acceptance-review"
            aria-labelledby="generated-acceptance-title"
          >
            <div>
              <h3 id="generated-acceptance-title" tabIndex={-1} ref={reviewHeading}>Save this week</h3>
              <p>Save the meals and shopping list. You’ll record cooking separately as the week goes on.</p>
            </div>
            {!acceptanceReview ? (
              <button
                type="button"
                onClick={reviewAcceptance}
                ref={reviewButton}
                disabled={!currentPersonalData || configurationStale}
              >
                Review before saving
              </button>
            ) : (
              <div className="v3-conversion-review">
                <dl>
                  <div>
                    <dt>Proposed meals</dt>
                    <dd>
                      {acceptanceReview.changes.meals} planned ·{" "}
                      {acceptanceReview.changes.skipped} skipped
                    </dd>
                  </div>
                  <div>
                    <dt>Existing week</dt>
                    <dd>
                      {acceptanceReview.changes.existingMealsReplaced}{" "}
                      prospective meals would change ·{" "}
                      {acceptanceReview.changes.existingLocksPreserved}{" "}
                      compatible locks retained
                    </dd>
                  </div>
                  <div>
                    <dt>Untouched</dt>
                    <dd>
                      {acceptanceReview.changes.existingMealsUntouched} existing
                      requirements outside this week
                    </dd>
                  </div>
                  <div>
                    <dt>Cooking</dt>
                    <dd>
                      {acceptanceReview.changes.cookEvents} proposed events ·{" "}
                      {acceptanceReview.changes.batches} unprepared batches
                    </dd>
                  </div>
                  <div>
                    <dt>Prepared food</dt>
                    <dd>{acceptanceReview.changes.preparedLotReservations} reservations from existing stock</dd>
                  </div>
                </dl>
                {acceptanceReview.blockers.length ||
                acceptanceReview.warnings.length ? (
                  <ul>
                    {[
                      ...acceptanceReview.blockers,
                      ...acceptanceReview.warnings,
                    ].map((issue) => (
                      <li key={`${issue.code}:${issue.entityIds.join(":")}`}>
                        <span>{issue.message}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p role="status">
                    This week is ready to save.
                  </p>
                )}
                {acceptanceReview.warnings.some(
                  ({ code }) => code === "existing-prospective-plan",
                ) && !acceptanceReview.candidate ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmReplace}
                      onChange={(event) =>
                        setConfirmReplace(event.target.checked)
                      }
                    />{" "}
                    Replace the meals you haven’t served this week. Meals you’ve eaten and your cooking history will be kept.
                  </label>
                ) : null}
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      returnToReviewButton.current = true;
                      setAcceptanceReview(null);
                    }}
                  >
                    Close review
                  </button>
                  {acceptanceReview.candidate ? (
                    <button type="button" onClick={downloadAcceptanceBackup}>
                      Download plan backup
                    </button>
                  ) : null}
                  {confirmReplace && !acceptanceReview.candidate ? (
                    <button type="button" onClick={reviewAcceptance}>
                      Review replacement
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="primary"
                    disabled={!acceptanceReview.candidate}
                    onClick={acceptWeek}
                  >
                    Save as My Week
                  </button>
                </div>
                {acceptanceMessage ? (
                  <p className="v3-commit-message" role="status">
                    {acceptanceMessage}
                  </p>
                ) : (
                  <p className="v3-commit-message">
                    {usingCloudStorage() ? "Your saved week is available on your signed-in devices." : "This week is saved on this browser."} Pantry stock changes only when you confirm cooking or purchases.
                  </p>
                )}
              </div>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
