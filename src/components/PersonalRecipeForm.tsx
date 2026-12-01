import { RecipeNotes } from './RecipeNotes';
import { isInPlanningCollection, setRecipeInCollection } from '../domain/recipeNotes';
import { fetchRecipeSource, parseRecipeSource, recipeSourceUrl, sourceNutritionFields, type SourceNutrition } from '../domain/recipeUrlImport';
import { appStorage, usingCloudStorage } from '../cloud/storage'
import { useRef, useState } from "react";
import { libraryIngredients as canonicalIngredients, libraryRecipes as pilotRecipes } from "../data/recipeLibrary";
import {
  activePersonalRecipes,
  addPrivateIngredient,
  exportPersonalRecipeLibrary,
  importedRecipeToPersonalInput,
  importPersonalRecipeLibrary,
  personalIngredientCatalog,
  removePersonalRecipe,
  savePersonalRecipeRevision,
  type PersonalRecipeLibrary,
} from "../domain/personalRecipesV3";
import type { MealKind } from "../domain/generateWeekPreview";
import type { UnitCode } from "../domain/catalog";

const units: UnitCode[] = [
  "g",
  "kg",
  "oz_mass",
  "lb",
  "ml",
  "l",
  "fl_oz",
  "tsp",
  "tbsp",
  "cup",
  "item",
  "clove",
  "head",
  "can",
  "pinch",
];
type Row = {
  ingredientId: string;
  variantId: string;
  amount: number | null;
  unit: UnitCode;
  optional: boolean;
  originalText: string | null;
};
const firstIngredient = canonicalIngredients[0];
const newRow = (): Row => ({
  ingredientId: firstIngredient.id,
  variantId: firstIngredient.variants[0].id,
  amount: 1,
  unit: firstIngredient.baseUnit,
  optional: false,
  originalText: null,
});

export function PersonalRecipeForm({
  library,
  onSaved,
  recoveryError = null,
  recoveryRaw = null,
}: {
  library: PersonalRecipeLibrary;
  onSaved: (library: PersonalRecipeLibrary) => void;
  recoveryError?: string | null;
  recoveryRaw?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [importedId, setImportedId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [storageNotes, setStorageNotes] = useState("");
  const [emoji, setEmoji] = useState("🍽️");
  const [servings, setServings] = useState(0);
  const [activeMinutes, setActiveMinutes] = useState<number | null>(null);
  const [totalMinutes, setTotalMinutes] = useState(0);
  const [inPlan, setInPlan] = useState(false);
  const [sourceJson, setSourceJson] = useState("");
  const [nutrients, setNutrients] = useState<SourceNutrition>({});
  const [nutritionConfirmed, setNutritionConfirmed] = useState(false);
  const [reportedTimes, setReportedTimes] = useState<{ prepMinutes: number | null; cookMinutes: number | null; totalMinutes: number | null }>();
  const [readingSource, setReadingSource] = useState(false);
  const sourceAttempt = useRef(0);
  const [roles, setRoles] = useState<MealKind[]>(["dinner"]);
  const [ingredients, setIngredients] = useState<Row[]>([newRow()]);
  const [confirmed, setConfirmed] = useState(false);
  const [ingredientQueries, setIngredientQueries] = useState<
    Record<number, string>
  >({});
  const [libraryQuery, setLibraryQuery] = useState("");
  const [visibleImports, setVisibleImports] = useState(24);
  const [message, setMessage] = useState<string | null>(null);
  const ingredientCatalog = personalIngredientCatalog(
    library,
    canonicalIngredients,
  );
  const importedSource = pilotRecipes.find(({ id }) => id === (importedId ?? editingId));

  const updateRow = (index: number, patch: Partial<Row>) =>
    setIngredients((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row,
      ),
    );
  const chooseIngredient = (index: number, ingredientId: string) => {
    const ingredient = ingredientCatalog.find(({ id }) => id === ingredientId)!;
    updateRow(index, {
      ingredientId,
      variantId: ingredient.variants[0].id,
      unit: ingredient.baseUnit,
    });
  };
  const reset = () => {
    sourceAttempt.current += 1;
    setReadingSource(false);
    setSourceJson("");
    setReportedTimes(undefined);
    setNutrients({});
    setNutritionConfirmed(false);
    setInPlan(false);
    setImportedId(null);
    setEditingId(null);
    setTitle("");
    setDescription("");
    setSourceUrl("");
    setNotes("");
    setStorageNotes("");
    setEmoji("🍽️");
    setServings(0);
    setActiveMinutes(null);
    setTotalMinutes(0);
    setRoles(["dinner"]);
    setIngredients([newRow()]);
    setConfirmed(false);
    setIngredientQueries({});
  };
  const startEdit = (personalRecipeId: string) => {
    setImportedId(null);
    const record = library.recipes.find(
      (item) => item.personalRecipeId === personalRecipeId,
    )!;
    const active = record.revisions.find(
      ({ recipe }) => recipe.identity.revisionId === record.activeRevisionId,
    )!.input;
    setEditingId(personalRecipeId);
    setInPlan(isInPlanningCollection(personalRecipeId));
    setReportedTimes(active.reportedTimes);
    setNutrients(active.reportedNutrition ?? {});
    setNutritionConfirmed(Boolean(active.reportedNutrition));
    setTitle(active.title);
    setDescription(active.description);
    setSourceUrl(active.sourceUrl ?? "");
    setNotes(active.notes);
    setStorageNotes(active.storageNotes);
    setEmoji(active.emoji);
    setServings(active.servings);
    setActiveMinutes(active.activeMinutes);
    setTotalMinutes(active.totalMinutes);
    setRoles([...active.mealRoles]);
    setIngredients(
      active.ingredients.map((item) => ({
        ...item,
        originalText: item.originalText ?? null,
      })),
    );
    setConfirmed(true);
    setIngredientQueries({});
    setMessage(null);
    setOpen(true);
  };
  const startImportedReview = (recipeId: string) => {
    const input = importedRecipeToPersonalInput(
      pilotRecipes.find(({ id }) => id === recipeId)!,
      new Date().toISOString(),
    );
    setEditingId(null);
    setImportedId(recipeId);
    setInPlan(true);
    setNutrients({});
    setNutritionConfirmed(false);
    setReportedTimes(undefined);
    setTitle(input.title);
    setDescription(input.description);
    setSourceUrl(input.sourceUrl ?? "");
    setNotes(input.notes);
    setStorageNotes("");
    setEmoji(input.emoji);
    setServings(input.servings);
    setActiveMinutes(input.activeMinutes);
    setTotalMinutes(input.totalMinutes);
    setRoles([...input.mealRoles]);
    setIngredients(
      input.ingredients.map((item) => ({
        ...item,
        originalText: item.originalText ?? null,
      })),
    );
    setConfirmed(false);
    setIngredientQueries({});
    setMessage(null);
    setOpen(true);
  };
  const download = (contents: string, name: string) => {
    const url = URL.createObjectURL(
      new Blob([contents], { type: "application/json" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const save = () => {
    try {
      const storage = appStorage();
      const now = new Date().toISOString();
      const existing = editingId
        ? library.recipes.find(
            ({ personalRecipeId }) => personalRecipeId === editingId,
          )!
        : null;
      const prior = existing?.revisions.find(
        ({ recipe }) =>
          recipe.identity.revisionId === existing.activeRevisionId,
      )?.input;
      if (activeMinutes === null) throw new Error("Enter your hands-on time after reviewing the source.");
      const personalRecipeId = editingId ?? importedId ?? crypto.randomUUID();
      const referenceUrl = importedSource?.source.url ?? (sourceUrl.trim() ? recipeSourceUrl(sourceUrl.trim()).href : null);
      const next = savePersonalRecipeRevision(
        storage,
        library,
        {
          personalRecipeId,
          revision: existing
            ? Math.max(
                ...existing.revisions.map(({ input }) => input.revision),
              ) + 1
            : 1,
          title,
          description,
          sourceUrl: referenceUrl,
          ...(nutritionConfirmed ? { reportedNutrition: nutrients } : {}),
          ...(reportedTimes ? { reportedTimes } : {}),
          notes,
          storageNotes,
          emoji,
          servings,
          activeMinutes,
          totalMinutes,
          mealRoles: roles,
          ingredients,
          authorshipConfirmed: confirmed as true,
          authorshipStatement:
            "Household reviewed source-linked planning facts for private local use only.",
          freshUseReviewed: confirmed as true,
          createdAt: prior?.createdAt ?? now,
          updatedAt: now,
        },
        ingredientCatalog,
      );
      setRecipeInCollection(personalRecipeId, inPlan, storage);
      onSaved(next);
      setMessage(
        `${title} ${editingId ? "has a new immutable revision" : inPlan ? "was added to your planning collection" : "was saved in your library"}. Storage and leftovers remain unavailable; generated drafts were invalidated.`,
      );
      reset();
      setOpen(false);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The personal recipe could not be saved locally.",
      );
    }
  };

  const remove = (personalRecipeId: string) => {
    try {
      const next = removePersonalRecipe(
        appStorage(),
        library,
        personalRecipeId,
      );
      onSaved(next);
      setDeleteId(null);
      setMessage(
        "Recipe removed. Immutable revisions in exported backups remain recoverable; generated drafts were invalidated.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Recipe could not be removed.",
      );
    }
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const next = importPersonalRecipeLibrary(
        appStorage(),
        library,
        await file.text(),
      );
      onSaved(next);
      setMessage(
        "Personal recipes imported with immutable histories preserved. Generated drafts were invalidated.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Import failed safely.",
      );
    }
  };
  const recipes = activePersonalRecipes(library);
  const enabledIds = new Set(recipes.map(({ identity }) => identity.recipeId));
  const importedMatches = pilotRecipes.filter((recipe) =>
    `${recipe.title} ${recipe.category} ${recipe.cuisine} ${recipe.tags.join(" ")} ${recipe.source.publisher} ${recipe.requirements.map(({ originalText }) => originalText).join(" ")}`
      .toLowerCase()
      .includes(libraryQuery.trim().toLowerCase()),
  );
  const addCustom = (index: number, name: string) => {
    try {
      const suffix = crypto.randomUUID().slice(0, 8);
      const slug =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 45) || "custom";
      const id = `ingredient-private-${slug}-${suffix}`;
      const variantId = `variant-private-${slug}-${suffix}`;
      const next = addPrivateIngredient(appStorage(), library, {
        id,
        variantId,
        name,
        unit: ingredients[index].unit,
      });
      onSaved(next);
      updateRow(index, { ingredientId: id, variantId });
      setIngredientQueries((current) => ({ ...current, [index]: "" }));
      setMessage(
        `${name} was added as a private ingredient. Recipe Lab will consolidate exact compatible units and flag other conversions.`,
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The private ingredient could not be added.",
      );
    }
  };

  const readSource = async (pasted: boolean) => {
    const attempt = ++sourceAttempt.current;
    setReadingSource(true);
    try {
      const url = recipeSourceUrl(sourceUrl.trim());
      const archived = !pasted && pilotRecipes.find(({ source }) => {
        const original = new URL(source.url);
        return original.origin === url.origin && original.pathname.replace(/\/$/, "") === url.pathname.replace(/\/$/, "");
      });
      if (archived) {
        if (library.recipes.some(({ personalRecipeId }) => personalRecipeId === archived.id)) startEdit(archived.id);
        else { startImportedReview(archived.id); setInPlan(false); }
        return;
      }
      const source = pasted ? parseRecipeSource(sourceJson, ingredientCatalog) : await fetchRecipeSource(url.href, ingredientCatalog);
      if (attempt !== sourceAttempt.current) return;
      if (source.title) setTitle(source.title);
      if (!description.trim()) setDescription(`Recipe linked from ${url.hostname}.`);
      setServings(source.servings ?? 0);
      setTotalMinutes(source.totalMinutes ?? 0);
      setActiveMinutes(null);
      setNutrients(source.nutrition);
      setNutritionConfirmed(false);
      setReportedTimes({ prepMinutes: source.prepMinutes, cookMinutes: source.cookMinutes, totalMinutes: source.totalMinutes });
      setIngredients(source.ingredients.length ? source.ingredients : [{ ...newRow(), ingredientId: "", variantId: "", amount: null }]);
      setIngredientQueries(Object.fromEntries(source.ingredients.flatMap((row, index) => row.ingredientId ? [] : [[index, row.ingredientName]])));
      setConfirmed(false);
      setMessage("Source facts loaded. Check missing times, portions, ingredient choices, and the nutrition basis before saving.");
    } catch (error) {
      if (attempt === sourceAttempt.current) setMessage(error instanceof TypeError ? "The source could not be read in this browser. Keep the link and paste permitted structured data or fill the editor." : error instanceof Error ? error.message : "Could not read source data.");
    } finally {
      if (attempt === sourceAttempt.current) setReadingSource(false);
    }
  };

  if (!open)
    return (
      <section className="personal-recipe-entry">
        <div>
          <p className="eyebrow">My Recipes · curated collection</p>
          <h3>
            {recipes.length
              ? `${recipes.length} personal recipe${recipes.length === 1 ? "" : "s"}`
              : "Add a recipe you use."}
          </h3>
          <p>
            Enter the ordinary planning details you know. Optional notes stay
            attached to the recipe; edits create revisions instead of
            overwriting history.
          </p>
        </div>
        <div className="personal-library-actions">
          <button
            type="button"
            onClick={() => {
              reset();
              setOpen(true);
              setMessage(null);
            }}
          >
            ＋ Add recipe
          </button>
          <button
            type="button"
            onClick={() =>
              download(
                exportPersonalRecipeLibrary(library),
                "recipe-lab-personal-recipes.json",
              )
            }
            disabled={!recipes.length}
          >
            Export JSON
          </button>
          <label className="button-like">
            Import JSON
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => void importFile(event.target.files?.[0])}
            />
          </label>
        </div>
        {recoveryError ? (
          <div className="personal-error" role="alert">
            <strong>Personal recipe recovery required</strong>
            <span>{recoveryError}</span>
            {recoveryRaw ? (
              <button
                type="button"
                onClick={() =>
                  download(
                    recoveryRaw,
                    "recipe-lab-personal-recipes-recovery.json",
                  )
                }
              >
                Download raw recovery
              </button>
            ) : null}
          </div>
        ) : null}
        {recipes.length ? (
          <div className="personal-recipe-library">
            {library.recipes.map((record) => {
              const recipe = recipes.find(
                ({ identity }) => identity.recipeId === record.personalRecipeId,
              )!;
              return (
                <article key={record.personalRecipeId}>
                  <div>
                    <span>{recipe.identity.emoji}</span>
                    <div>
                      <strong>{recipe.identity.title}</strong>
                      <small>
                        {recipe.mealRoles.primary.join(" · ")} ·{" "}
                        {record.revisions.length} revision
                        {record.revisions.length === 1 ? "" : "s"} · {isInPlanningCollection(record.personalRecipeId) ? "In planning collection" : "Library only"}
                      </small>
                    </div>
                  </div>
                  <div>
                    <button
                      type="button"
                      onClick={() => startEdit(record.personalRecipeId)}
                    >
                      Edit
                    </button>
                    {!recipe.source.canonicalUrl.includes('.invalid/') ? <a href={recipe.source.canonicalUrl} target="_blank" rel="noreferrer">Open original source</a> : null}
                    <RecipeNotes recipeId={record.personalRecipeId} onSave={() => onSaved({ ...library })}/>
                    <details>
                      <summary>History</summary>
                      <ol>
                        {[...record.revisions]
                          .reverse()
                          .map(({ input, recipe: revision }) => (
                            <li key={revision.identity.revisionId}>
                              <strong>
                                r{input.revision} · {input.title}
                              </strong>
                              <span>
                                {new Date(input.updatedAt).toLocaleString()} ·{" "}
                                {revision.identity.revisionId}
                              </span>
                            </li>
                          ))}
                      </ol>
                    </details>
                    {deleteId === record.personalRecipeId ? (
                      <>
                        <button type="button" onClick={() => setDeleteId(null)}>
                          Keep
                        </button>
                        <button
                          type="button"
                          className="danger"
                          onClick={() => remove(record.personalRecipeId)}
                        >
                          Confirm delete
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setDeleteId(record.personalRecipeId)}
                      >
                        Delete…
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
        <details className="imported-recipe-browser"><summary>Browse the imported recipe archive</summary>
          <div>
            <div>
              <p className="eyebrow">Your imported library</p>
              <h3>Review and enable any of {pilotRecipes.length} recipes.</h3>
              <p>
                Existing source facts are prefilled. Confirm only portions,
                timing, ingredient choices, and fresh meal roles; stored-meal
                use stays off.
              </p>
            </div>
            <label>
              Search imported recipes
              <input
                value={libraryQuery}
                onChange={(event) => { setLibraryQuery(event.target.value); setVisibleImports(24); }}
                placeholder="Recipe, publisher, or ingredient"
              />
            </label>
          </div>
          <div>
            {importedMatches.slice(0, visibleImports).map((recipe) => (
              <article key={recipe.id}>
                <div>
                  <span>{recipe.emoji}</span>
                  <div>
                    <strong>{recipe.title}</strong>
                    <small>
                      {recipe.yield.source.label} · {recipe.times.totalMinutes}{" "}
                      min · {recipe.source.publisher}
                    </small>
                  </div>
                </div>
                <details>
                  <summary>
                    Review {recipe.requirements.length} ingredient lines
                  </summary>
                  <ul>
                    {recipe.requirements.map((requirement) => (
                      <li key={requirement.id}>
                        {requirement.originalText}
                        {requirement.confidence === "needs-review" ? (
                          <b> Check choice</b>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <a href={recipe.source.url} target="_blank" rel="noreferrer">
                    Open original source ↗
                  </a>
                </details>
                {enabledIds.has(recipe.id) ? (
                  <button type="button" onClick={() => startEdit(recipe.id)}>
                    Enabled · edit
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => startImportedReview(recipe.id)}
                  >
                    Review &amp; enable
                  </button>
                )}
              </article>
            ))}
            {importedMatches.length > visibleImports ? <button type="button" onClick={() => setVisibleImports((count) => count + 24)}>Show more recipes</button> : null}
            {!importedMatches.length ? <p>No imported recipes match this search.</p> : null}
          </div>
        </details>
        <p className="personal-catalog-note">
          Private ingredients stay in your workspace. Exact compatible units
          consolidate; uncertain conversions remain visible for review.
        </p>
        {message ? <p role="status">{message}</p> : null}
      </section>
    );

  return (
    <section
      className="personal-recipe-form"
      aria-labelledby="personal-recipe-title"
    >
      <div className="personal-form-heading">
        <div>
          <p className="eyebrow">{usingCloudStorage() ? "Saved in this kitchen" : "Saved in this browser"}</p>
          <h3 id="personal-recipe-title">
            {editingId ? "Edit personal recipe" : importedSource ? "Review imported recipe" : "Add a personal recipe"}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            reset();
          }}
        >
          Cancel
        </button>
      </div>
      <p className="personal-boundary">

        {editingId
          ? "Saving creates a new revision."
          : "Recipe Lab will use the facts you confirm for fresh planning."}{" "}
        Storage notes remain notes until separately safety-reviewed.
      </p>
      {importedSource ? <p className="personal-boundary">
        <a href={importedSource.source.url} target="_blank" rel="noreferrer">Open {importedSource.source.publisher} recipe ↗</a>
        {" · Source yield: "}{importedSource.yield.source.label}. {importedSource.yield.planningServings.assumption} Review the hands-on estimate, which starts at the full recipe time.
      </p> : null}
      <div className="cycle-fields recipe-url-fields">
        <label>Recipe source URL <input type="url" value={sourceUrl} readOnly={Boolean(importedSource)} placeholder="https://…" onChange={(event) => {
          sourceAttempt.current += 1;
          setReadingSource(false);
          setSourceUrl(event.target.value);
          setNutritionConfirmed(false);
          setReportedTimes(undefined);
          setNutrients({});
        }}/></label>
        {!editingId && !importedSource ? <>
          <button type="button" disabled={!sourceUrl.trim() || readingSource} onClick={() => void readSource(false)}>{readingSource ? "Reading recipe…" : "Prefill from source URL"}</button>
          <details>
            <summary>Paste permitted Recipe structured data</summary>
            <label>Recipe JSON-LD<textarea maxLength={1_000_000} value={sourceJson} onChange={(event) => setSourceJson(event.target.value)}/></label>
            <button type="button" disabled={!sourceUrl.trim() || !sourceJson.trim() || readingSource} onClick={() => void readSource(true)}>Prefill from pasted data</button>
          </details>
        </> : null}
      </div>
      {reportedTimes ? <p>Publisher timing · Prep {reportedTimes.prepMinutes ?? "unknown"} · Cooking {reportedTimes.cookMinutes ?? "unknown"} · Total {reportedTimes.totalMinutes ?? "unknown"} minutes. Enter your hands-on time separately.</p> : null}
      <div className="personal-basics">
        <label>
          Recipe name
          <input
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label>
          Emoji
          <input
            value={emoji}
            maxLength={8}
            onChange={(event) => setEmoji(event.target.value)}
          />
        </label>
        <label className="wide">
          Description
          <input
            value={description}
            maxLength={500}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label>
          Output portions
          <input
            type="number"
            min="1"
            value={servings || ""}
            onChange={(event) =>
              setServings(Number(event.target.value))
            }
          />
        </label>
        <label>
          Hands-on minutes
          <input
            type="number"
            min="0"
            value={activeMinutes ?? ""}
            onChange={(event) =>
              setActiveMinutes(event.target.value === "" ? null : Math.max(0, Number(event.target.value)))
            }
          />
        </label>
        <label>
          Total minutes
          <input
            type="number"
            min="1"
            value={totalMinutes || ""}
            onChange={(event) =>
              setTotalMinutes(Number(event.target.value))
            }
          />
        </label>
      </div>
      {sourceUrl.trim() ? <details className="cycle-fields">
        <summary>Publisher nutrition per serving</summary>
        {(Object.entries(sourceNutritionFields) as [keyof SourceNutrition, string][]).map(([field, label]) => <label key={field}>{label}
          <input type="number" min="0" step="any" value={nutrients[field] ?? ""} onChange={(event) => {
            const next = { ...nutrients };
            if (event.target.value === "") delete next[field];
            else next[field] = Number(event.target.value);
            setNutrients(next);
          }}/>
        </label>)}
        <label className="check-label"><input type="checkbox" disabled={!Object.keys(nutrients).length} checked={nutritionConfirmed} onChange={(event) => setNutritionConfirmed(event.target.checked)}/> I verified these are publisher values per serving</label>
      </details> : null}
      <div className="personal-notes">
        <label>
          Recipe notes <span>optional</span>
          <textarea
            value={notes}
            maxLength={2000}
            placeholder="Equipment, substitutions, or reminders"
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
        <label>
          Storage or reheating notes{" "}
          <span>optional · not a safety approval</span>
          <textarea
            value={storageNotes}
            maxLength={1000}
            placeholder="Only enter guidance you already use or have evidence for"
            onChange={(event) => setStorageNotes(event.target.value)}
          />
        </label>
      </div>
      <fieldset className="personal-roles">
        <legend>Meal roles</legend>
        {(["breakfast", "lunch", "dinner"] as MealKind[]).map((role) => (
          <label key={role}>
            <input
              type="checkbox"
              checked={roles.includes(role)}
              onChange={(event) =>
                setRoles((current) =>
                  event.target.checked
                    ? [...current, role]
                    : current.filter((item) => item !== role),
                )
              }
            />
            {role}
          </label>
        ))}
      </fieldset>
      <div className="personal-ingredients">
        <div>
          <strong>Ingredients</strong>
          <button
            type="button"
            onClick={() => setIngredients((current) => [...current, newRow()])}
          >
            ＋ Add ingredient
          </button>
        </div>
        {ingredients.map((row, index) => {
          const ingredient = ingredientCatalog.find(
            ({ id }) => id === row.ingredientId,
          );
          const query = ingredientQueries[index]?.trim().toLowerCase() ?? "";
          const matches = ingredientCatalog.filter(
            (item) =>
              !query ||
              item.displayName.toLowerCase().includes(query) ||
              item.variants.some(({ label }) =>
                label.toLowerCase().includes(query),
              ),
          );
          const shown = matches.slice(0, 60);
          const options = !ingredient || shown.some(({ id }) => id === row.ingredientId)
            ? shown
            : [ingredient, ...shown];
          return (
            <div className="personal-ingredient-row" key={index}>
              {row.originalText ? (
                <p className="ingredient-source-line">
                  <strong>Source:</strong> {row.originalText}
                </p>
              ) : null}
              <label className="ingredient-search">
                Search ingredient
                <input
                  aria-label={`Search ingredient ${index + 1}`}
                  value={ingredientQueries[index] ?? ""}
                  placeholder="Type a name or form"
                  onChange={(event) =>
                    setIngredientQueries((current) => ({
                      ...current,
                      [index]: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                Ingredient
                <select
                  aria-label={`Ingredient ${index + 1}`}
                  value={row.ingredientId}
                  onChange={(event) => {
                    chooseIngredient(index, event.target.value);
                    setIngredientQueries((current) => ({
                      ...current,
                      [index]: "",
                    }));
                  }}
                >
                  {!ingredient ? <option value="">Choose a normalized ingredient</option> : null}
                  {options.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Variant
                <select
                  aria-label={`Ingredient ${index + 1} variant`}
                  value={row.variantId}
                  onChange={(event) =>
                    updateRow(index, { variantId: event.target.value })
                  }
                >
                  {!ingredient ? <option value="">Select ingredient first</option> : null}
                  {ingredient?.variants.map((variant) => (
                    <option value={variant.id} key={variant.id}>
                      {variant.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Amount <span>blank = unresolved</span>
                <input
                  aria-label={`Ingredient ${index + 1} amount`}
                  type="number"
                  min="0.01"
                  step="any"
                  value={row.amount ?? ""}
                  onChange={(event) =>
                    updateRow(index, {
                      amount:
                        event.target.value === ""
                          ? null
                          : Number(event.target.value),
                    })
                  }
                />
              </label>
              <label>
                Unit
                <select
                  aria-label={`Ingredient ${index + 1} unit`}
                  value={row.unit}
                  onChange={(event) =>
                    updateRow(index, { unit: event.target.value as UnitCode })
                  }
                >
                  {units.map((unit) => (
                    <option value={unit} key={unit}>
                      {unit}
                    </option>
                  ))}
                </select>
              </label>
              <label className="optional-check">
                <input
                  type="checkbox"
                  checked={row.optional}
                  onChange={(event) =>
                    updateRow(index, { optional: event.target.checked })
                  }
                />{" "}
                Optional
              </label>
              <button
                type="button"
                disabled={ingredients.length === 1}
                onClick={() =>
                  setIngredients((current) =>
                    current.filter((_, rowIndex) => rowIndex !== index),
                  )
                }
              >
                Remove
              </button>
              {query && (!ingredient || matches.length === 0) ? (
                <small>
                  No normalized match.{" "}
                  <button
                    type="button"
                    onClick={() =>
                      addCustom(index, ingredientQueries[index].trim())
                    }
                  >
                    Add “{ingredientQueries[index].trim()}” privately
                  </button>{" "}
                  using the selected unit; incompatible conversions will stay
                  unresolved.
                </small>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="personal-confirmations">
        <label className="check-label"><input type="checkbox" checked={inPlan} onChange={(event) => setInPlan(event.target.checked)}/> Include in my active planning collection</label>
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>
            <strong>
              I reviewed the source, portions, time, selected ingredients, and meal roles.
            </strong>{" "}
            Enable fresh planning separately. Use a prep review for storage, reheating, and leftovers.
          </span>
        </label>
      </div>
      {message ? (
        <p className="personal-error" role="alert">
          {message}
        </p>
      ) : null}
      <div className="personal-form-actions">
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            reset();
          }}
        >
          Cancel
        </button>
        <button
          className="primary"
          type="button"
          disabled={
            !title.trim() ||
            !description.trim() ||
            !roles.length ||
            !confirmed ||
            !servings || !totalMinutes || activeMinutes === null || totalMinutes < activeMinutes ||
            ingredients.some(({ ingredientId, variantId }) => !ingredientId || !variantId)
          }
          onClick={save}
        >
          {editingId ? "Save new revision" : "Save recipe"}
        </button>
      </div>
    </section>
  );
}
