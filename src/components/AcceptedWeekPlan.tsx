import { formatKitchenQuantity } from '../domain/units'
import { RecipeThumbnail } from './RecipeThumbnail';
import { appStorage } from '../cloud/storage'
import { confirmGroceryPurchase, groceryPurchaseKey, outstandingShoppingDemand, type UpdateWeeklyOperations, type WeeklyOperations } from "../domain/weeklyOperations";
import type { PantryLot } from "../domain/personalData";
import { loadLocalPrices, pricePackagePurchase } from "../domain/basketPricing";
import { unitCodeSchema, type UnitCode } from "../domain/catalog";
import { convertQuantity } from "../domain/units";
import { useMemo, useState } from "react";
import type { AcceptedWeekPlanEnvelope } from "../domain/weekDraftAcceptanceV3";
import type { SavedWeekEdit } from "../domain/savedWeekEdits";
import { MealFeedback } from "./MealFeedback";
import { BasketEstimate } from "./BasketEstimate";
import { libraryIngredients } from "../data/ingredientCatalog";
import { inspectPersonalRecipeLibrary, personalIngredientCatalog } from "../domain/personalRecipesV3";

const CHECKS_KEY = "recipe-lab.generated-grocery-checks.v1";
const meals = ["breakfast", "lunch", "dinner"] as const;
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

function readChecks(): Record<string, boolean> {
  try {
    const parsed = JSON.parse(appStorage().getItem(CHECKS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, boolean>)
      : {};
  } catch {
    return {};
  }
}

function keyFor(
  envelope: AcceptedWeekPlanEnvelope,
  ingredientId: string,
  variantId: string,
) {
  return `${envelope.current.request.horizon.start}:${ingredientId}:${variantId}`;
}

export function AcceptedWeekCalendar({
  envelope,
  onEdit,
  busy = false,
  onFeedback,
  operations,
}: {
  envelope: AcceptedWeekPlanEnvelope;
  onEdit?: (edit: SavedWeekEdit) => void;
  busy?: boolean;
  onFeedback?: () => void;
  operations?: WeeklyOperations;
}) {
  const plan = envelope.current;
  const recipes = useMemo(
    () =>
      new Map(
        plan.request.recipeSnapshot.map((recipe) => [
          recipe.identity.recipeId,
          recipe,
        ]),
      ),
    [plan.request.recipeSnapshot],
  );
  const dates = useMemo(
    () =>
      Array.from({ length: 7 }, (_, index) => {
        const date = new Date(`${plan.request.horizon.start}T12:00:00.000Z`);
        date.setUTCDate(date.getUTCDate() + index);
        return date.toISOString().slice(0, 10);
      }),
    [plan.request.horizon.start],
  );
  return (
    <section className="accepted-plan" aria-labelledby="accepted-plan-title">
      <header className="accepted-plan-heading">
        <div>
          <p className="eyebrow">Your saved week</p>
          <h2 id="accepted-plan-title">
            {friendly(plan.request.horizon.start, {
              month: "long",
              day: "numeric",
            })}
            –
            {friendly(plan.request.horizon.end, {
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </h2>
          <p>
            {plan.draft.status === "complete"
              ? "Every requested meal is covered."
              : `${plan.draft.unmetRequirements.length} meal${plan.draft.unmetRequirements.length === 1 ? "" : "s"} remain open.`}{" "}
            Saved locally on {new Date(plan.acceptedAt).toLocaleString()}.
          </p>
        </div>
        <span className={`saved-status ${plan.draft.status}`}>
          {plan.draft.status === "complete" ? "Complete plan" : "Partial plan"}
        </span>
      </header>
      <div className="generated-week accepted-calendar">
        {dates.map((date) => (
          <article key={date}>
            <header>
              <span>{friendly(date, { weekday: "short" })}</span>
              <strong>
                {friendly(date, { month: "short", day: "numeric" })}
              </strong>
            </header>
            {meals.map((meal) => {
              const item = plan.draft.meals.find(
                (candidate) =>
                  candidate.date === date && candidate.meal === meal,
              );
              const recipe = item?.recipeId ? recipes.get(item.recipeId) : null;
              const requirement = item
                ? plan.request.mealRequirements.find(
                    ({ mealRequirementId }) =>
                      mealRequirementId === item.mealRequirementId,
                  )
                : null;
              const allocation = plan.draft.allocations.find(({ allocationId }) => allocationId === item?.allocationId);
              const logged = Boolean(operations && item && (operations.eaten[item.mealRequirementId] || (allocation?.source.kind === "planned-batch" && operations.cooked[allocation.source.batchId])));
              return (
                <div
                  className={`generated-meal ${item?.status ?? "unmet"}`}
                  key={meal}
                >
                  <div>
                    <span>{meal}</span>
                    {item?.service ? (
                      <b>{item.service === "fresh" ? "Fresh" : item.service === "frozen-leftover" ? "Frozen" : "Leftover"}</b>
                    ) : null}
                  </div>
                  {item?.status === "planned" ? (
                    <>
                      <strong>
                        {recipe ? <RecipeThumbnail recipeId={recipe.identity.recipeId}/> : null}
                        {recipe?.identity.title ?? "Saved recipe"}
                      </strong>
                      <small>
                        {item.requestedPortions} portion
                        {item.requestedPortions === 1 ? "" : "s"}
                      </small>
                      {item.recipeId ? <MealFeedback mealId={item.mealRequirementId} recipeId={item.recipeId} onChange={onFeedback} planningOnly={Boolean(operations)}/> : null}
                      {logged ? <small>{operations?.eaten[item.mealRequirementId] ? "Eaten" : "Batch prepared"} · <a href="#daily-cooking">Daily cooking</a></small> : null}
                      {onEdit && !logged ? (
                        <fieldset className="saved-meal-actions" disabled={busy} aria-label={`Edit ${friendly(date)} ${meal}`}>
                          <form onSubmit={(event) => {
                            event.preventDefault();
                            const portions = Number(new FormData(event.currentTarget).get("portions"));
                            if (portions !== item.requestedPortions) onEdit({ date, meal, action: "portions", portions });
                          }}>
                          <label>
                            Portions
                            <input
                              aria-label={`${date} ${meal} saved portions`}
                              type="number"
                              name="portions"
                              required
                              min="1"
                              max="12"
                              defaultValue={item.requestedPortions}
                              disabled={requirement?.lock.locked}
                            />
                          </label>
                          <button type="submit" disabled={requirement?.lock.locked}>Apply</button>
                          </form>
                          <button
                            type="button"
                            disabled={requirement?.lock.locked}
                            onClick={() =>
                              onEdit({
                                date,
                                meal,
                                action: "try-another",
                              })
                            }
                          >
                            Change
                          </button>
                          <button
                            type="button"
                            aria-pressed={requirement?.lock.locked ?? false}
                            onClick={() =>
                              onEdit({
                                date,
                                meal,
                                action: "lock",
                              })
                            }
                          >
                            {requirement?.lock.locked ? "Unlock" : "Lock"}
                          </button>
                          <button
                            type="button"
                            disabled={requirement?.lock.locked}
                            onClick={() =>
                              onEdit({ date, meal, action: "skip" })
                            }
                          >
                            Skip
                          </button>
                        </fieldset>
                      ) : null}
                    </>
                  ) : item?.status === "skipped" ? (
                    <>
                      <strong>Intentionally skipped</strong>
                      {onEdit ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            onEdit({ date, meal, action: "restore" })
                          }
                        >
                          Restore
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <strong>Open meal</strong>
                      {onEdit && item ? <button type="button" disabled={busy} onClick={() => onEdit({ date, meal, action: "restore" })}>Find a recipe</button> : null}
                    </>
                  )}
                </div>
              );
            })}
          </article>
        ))}
      </div>
      {plan.draft.shoppingReadiness.status !== "ready" ? (
        <p className="accepted-warning" role="status">
          <strong>Shopping review needed.</strong> Known quantities are saved,
          but {plan.draft.shoppingReadiness.unresolvedLineCount} ingredient line
          {plan.draft.shoppingReadiness.unresolvedLineCount === 1 ? "" : "s"}{" "}
          still need confirmation.
        </p>
      ) : null}
    </section>
  );
}

export function AcceptedWeekGrocery({
  envelope, operations, pantry, onUpdate, onManagePrices,
}: {
  envelope: AcceptedWeekPlanEnvelope;
  operations?: WeeklyOperations;
  pantry?: PantryLot[];
  onUpdate?: UpdateWeeklyOperations;
  onManagePrices?: () => void;
}) {
  const [purchaseMessage, setPurchaseMessage] = useState("");
  const [checks, setChecks] = useState(readChecks);
  const toggle = (key: string, checked: boolean) => {
    const next = { ...checks, [key]: checked };
    setChecks(next);
    try {
      appStorage().setItem(CHECKS_KEY, JSON.stringify(next));
    } catch {
      /* keep the current session usable */
    }
  };
  const [extraPurchase, setExtraPurchase] = useState<string | null>(null);
  const [now] = useState(() => new Date().toISOString());
  const demandSaved = envelope.current.groceryProvenance.demand;
  const planned = envelope.current.draft.meals.filter(({ status }) => status === "planned");
  const [ingredients] = useState(() => {
    const library = inspectPersonalRecipeLibrary(appStorage()).library;
    return library ? personalIngredientCatalog(library, libraryIngredients) : libraryIngredients;
  });
  let demand = demandSaved;
  let currentDemandUnavailable = false;
  if (operations && pantry) {
    try { demand = outstandingShoppingDemand(envelope.current, operations, pantry, ingredients, now); }
    catch { currentDemandUnavailable = true; }
  }
  const prices = loadLocalPrices(ingredients);
  const displayedLines = [...demand.lines, ...demandSaved.lines.filter((line) =>
    operations?.purchases[groceryPurchaseKey(envelope.current.request.horizon.start, line)]?.length &&
    !demand.lines.some((item) => item.canonicalIngredientId === line.canonicalIngredientId && item.variantId === line.variantId),
  ).map((line) => ({ ...line, total: 0, unresolved: false, knownSubtotal: 0, contributions: [], pantry: { ...line.pantry, applied: 0, knownToBuy: 0, toBuy: 0 } }))];
  return (
    <section className="accepted-grocery" aria-label="Saved plan grocery list">
      {onUpdate ? <p>Check off items as you shop. Confirm purchases separately with the actual quantity to add them to Pantry.</p> : null}
      <p role="status">{purchaseMessage}</p>
      <BasketEstimate demand={demand} ingredients={ingredients} onManagePrices={onManagePrices} meals={planned.length} portions={planned.reduce((sum, meal) => sum + meal.requestedPortions, 0)}/>
      {currentDemandUnavailable ? <p role="alert">Current stock could not be matched to the saved recipes. The original shopping quantities are shown.</p> : null}
      {!displayedLines.length ? <p>No outstanding grocery lines.</p> : null}
      {displayedLines.map((line) => {
        const key = keyFor(
          envelope,
          line.canonicalIngredientId,
          line.variantId,
        );
        const checked = checks[key] ?? false;
        const week = envelope.current.request.horizon.start;
        const purchases = operations?.purchases[groceryPurchaseKey(week, line)] ?? [];
        const ingredient = ingredients.find(({ id }) => id === line.canonicalIngredientId);
        const price = prices.find(({ ingredientId, variantId }) => ingredientId === line.canonicalIngredientId && variantId === line.variantId);
        const availableUnits = unitCodeSchema.options.filter((unit) => {
          try { convertQuantity({ amount: 1, unit }, line.unit, ingredient); return true } catch { return false }
        });
        let suggested = line.unresolved ? undefined : line.pantry.knownToBuy || undefined;
        if (price && ingredient && suggested) {
          try {
            const checkout = pricePackagePurchase({ amount: suggested, unit: line.unit }, ingredient, price);
            suggested = Number(checkout.usablePurchased.amount.toFixed(6));
          } catch { /* user enters the actual amount in the grocery unit */ }
        }
        return (
          <article
            key={key}
            tabIndex={-1}
            className={`${line.unresolved ? "unresolved" : ""} ${checked ? "checked" : ""}`}
          >
            <label className="grocery-check">
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => toggle(key, event.target.checked)}
              />
              <span>
                <strong>{line.name}</strong>
                <small>{line.variant}</small>
              </span>
            </label>
            {line.unresolved ? (
              <span className="review-badge">Needs review</span>
            ) : null}
            <div className="coverage-grid">
              <div>
                <span>Required</span>
                <strong>
                  {line.total === null
                    ? "Partly unresolved"
                    : `${formatKitchenQuantity(line.total, line.unit, line.contributions.some(({ approximate }) => approximate))}`}
                </strong>
              </div>
              <div>
                <span>In pantry</span>
                <strong>
                  {formatKitchenQuantity(line.pantry.applied, line.unit)}
                </strong>
              </div>
              <div>
                <span>To buy</span>
                <strong>
                  {line.pantry.toBuy === null
                    ? `At least ${formatKitchenQuantity(line.pantry.knownToBuy, line.unit, line.contributions.some(({ approximate }) => approximate))}`
                    : `${formatKitchenQuantity(line.pantry.toBuy, line.unit, line.contributions.some(({ approximate }) => approximate))}`}
                </strong>
              </div>
            </div>
            {purchases.length ? <p>Purchase confirmed · {purchases.reduce((sum, receipt) => sum + receipt.amount, 0)} {line.unit} total. Correct remaining stock in Pantry.</p> : null}
            {purchases.length && extraPurchase !== key && onUpdate && line.pantry.knownToBuy > 0 ? <button type="button" onClick={() => setExtraPurchase(key)}>Record another purchase</button> : null}
            {onUpdate && pantry && !currentDemandUnavailable && ((!purchases.length && (line.unresolved || line.pantry.knownToBuy > 0)) || extraPurchase === key) ? <details open={extraPurchase === key ? true : undefined}>
              <summary>Record purchase</summary>
              <form className="cycle-fields" onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                const row = event.currentTarget.closest("article");
                try {
                  onUpdate((current) => confirmGroceryPurchase(current, pantry, {
                    week, line, amount: convertQuantity({ amount: Number(data.get("amount")), unit: data.get("unit") as UnitCode }, line.unit, ingredient).amount, bestBy: String(data.get("best-by") || "") || null,
                    purchasedAt: new Date().toISOString(), expectedPurchases: purchases.length,
                  }));
                  setExtraPurchase(null);
                  window.requestAnimationFrame(() => row?.focus({ preventScroll: true }));
                  setPurchaseMessage(`${line.name} added to Pantry.`);
                } catch (error) { setPurchaseMessage(error instanceof Error ? error.message : "Purchase could not be saved."); }
              }}>
                <label>Actual total purchased <input name="amount" type="number" step="any" min="0.000001" defaultValue={suggested} required/></label>
                <label>Purchased unit <select name="unit" defaultValue={line.unit}>{availableUnits.map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
                {price ? <small>Preferred package: {price.amount} {price.unit === 'oz_mass' ? 'oz (weight)' : price.unit === 'fl_oz' ? 'fl oz' : price.unit}. {price.usableYield ? `Enter the total usable quantity in ${line.unit}. ` : ''}Adjust the amount to match what you bought.</small> : null}
                <label>Best-by date (optional) <input name="best-by" type="date"/></label>
                <button className="primary" type="submit">Confirm purchase</button>
              </form>
            </details> : null}
            <details>
              <summary>
                {line.contributions.length} cooking batch contribution
                {line.contributions.length === 1 ? "" : "s"}
              </summary>
              <ul>
                {line.contributions.map((item) => (
                  <li key={`${item.batchId}:${item.requirementId}`}>
                    <span>{item.originalText}</span>
                    <b>
                      {item.amount === null
                        ? (item.note ?? "Needs review")
                        : `${item.amount} ${item.unit}`}
                    </b>
                  </li>
                ))}
              </ul>
            </details>
          </article>
        );
      })}
      {demand.uncertainties.length ? (
        <aside className="accepted-warning">
          <strong>Before shopping</strong>
          <ul>
            {demand.uncertainties.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </aside>
      ) : null}
    </section>
  );
}
