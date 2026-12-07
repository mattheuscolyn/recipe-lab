import { LibraryCookingGuide } from './CookTonight'
import type {RecipeV3} from '../domain/recipeV3'
import { isSelectableIngredient, suspiciousIngredientName } from '../domain/ingredientNames'
import { estimateBatchNutrition } from '../domain/batchNutrition'
import { loadPrepReviews, savePrepReviews } from '../domain/householdPrepReview'
import { convertQuantity, ingredientForVariant } from '../domain/units'
import { ActionMenu } from './ActionMenu';
import { RecipeThumbnail } from './RecipeThumbnail';
import { readRecipePhoto, saveRecipePhoto, uploadRecipePhoto } from '../cloud/recipePhotos';
import { RecipeNotes } from './RecipeNotes';
import { isInPlanningCollection, setRecipeInCollection } from '../domain/recipeNotes';
import { fetchRecipeSource, parseRecipeSource, recipeSourceUrl, sourceNutritionFields, type SourceNutrition } from '../domain/recipeUrlImport';
import { saveIngredientDefinition } from '../domain/ingredientManagement'
import { appStorage, sharedRecipeCatalogKey } from '../cloud/storage'
import { useRef, useState } from "react";
import { libraryIngredients as canonicalIngredients } from "../data/ingredientCatalog";
import {
  activePersonalRecipes,
  exportPersonalRecipeLibrary,
  personalIngredientCatalog,
  removePersonalRecipe,
  savePersonalRecipeRevision,
  type PersonalRecipeLibrary,
  type PersonalRecipeInput,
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
  preparation?: string | null;
};
const newRow = (): Row => ({
  ingredientId: "",
  variantId: "",
  amount: null,
  unit: "item",
  optional: false,
  originalText: null,
});
type BatchBasis = NonNullable<PersonalRecipeInput['inferredBatchBasis']>;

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
  const [cooking,setCooking] = useState<RecipeV3|null>(null)
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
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
  const [inPlan, setInPlan] = useState(true);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoCredit, setPhotoCredit] = useState("");
  const [photoPermission, setPhotoPermission] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sourceJson, setSourceJson] = useState("");
  const [nutrients, setNutrients] = useState<SourceNutrition>({});
  const [nutritionConfirmed, setNutritionConfirmed] = useState(false);
  const [batchBasis, setBatchBasis] = useState<BatchBasis>();
  const [reportedTimes, setReportedTimes] = useState<{ prepMinutes: number | null; cookMinutes: number | null; totalMinutes: number | null }>();
  const [readingSource, setReadingSource] = useState(false);
  const sourceAttempt = useRef(0);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusEditor = () => window.requestAnimationFrame(() => editorHeading.current?.focus());
  const focusLibrary = (id: string | null) => window.requestAnimationFrame(() =>
    (id ? editButtons.current.get(id) ?? addButton.current : addButton.current)?.focus(),
  );
  const [roles, setRoles] = useState<MealKind[]>(["dinner"]);
  const [ingredients, setIngredients] = useState<Row[]>([newRow()]);
  const [confirmed, setConfirmed] = useState(false);
  const [ingredientQueries, setIngredientQueries] = useState<
    Record<number, string>
  >({});
  const [message, setMessage] = useState<string | null>(null);
  const ingredientCatalog = personalIngredientCatalog(
    library,
    canonicalIngredients,
  );

  const updateRow = (index: number, patch: Partial<Row>) =>
    setIngredients((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row,
      ),
    );
  const chooseIngredient = (index: number, ingredientId: string) => {
    const ingredient = ingredientCatalog.find(({ id }) => id === ingredientId)!;
    const current = ingredients[index];
    const variant = ingredient.variants.find(({ id }) => ingredientForVariant(ingredient, id).baseUnit === current.unit) ?? ingredient.variants[0];
    updateRow(index, { ingredientId, variantId: variant.id, unit: current.originalText ? current.unit : ingredientForVariant(ingredient, variant.id).baseUnit });
  };
  const reset = () => {
    sourceAttempt.current += 1;
    setReadingSource(false);
    setSourceJson("");
    setReportedTimes(undefined);
    setNutrients({});
    setNutritionConfirmed(false);
    setBatchBasis(undefined);
    setInPlan(true);
    setPhotoFile(null);
    setPhotoCredit("");
    setPhotoPermission(false);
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
    const record = library.recipes.find(
      (item) => item.personalRecipeId === personalRecipeId,
    )!;
    const active = record.revisions.find(
      ({ recipe }) => recipe.identity.revisionId === record.activeRevisionId,
    )!.input;
    setEditingId(personalRecipeId);
    setPhotoCredit(readRecipePhoto(personalRecipeId)?.attribution ?? "");
    setInPlan(isInPlanningCollection(personalRecipeId));
    setReportedTimes(active.reportedTimes);
    setNutrients(active.reportedNutrition ?? {});
    setNutritionConfirmed(Boolean(active.reportedNutrition));
    setBatchBasis(active.inferredBatchBasis);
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
    focusEditor();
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
  const save = async () => {
    setSaving(true);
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
      ingredients.forEach((row, index) => {
        if (row.amount === null) return;
        const ingredient = ingredientCatalog.find(({ id }) => id === row.ingredientId);
        if (!ingredient) return;
        const basis = ingredientForVariant(ingredient, row.variantId);
        try { convertQuantity({ amount: row.amount, unit: row.unit }, basis.baseUnit, basis); }
        catch { throw new Error(`Ingredient ${index + 1}: choose a form compatible with ${row.unit}, or leave the amount unresolved.`); }
      });
      const personalRecipeId = editingId ?? crypto.randomUUID();
      const referenceUrl = sourceUrl.trim() ? recipeSourceUrl(sourceUrl.trim()).href : null;
      const existingPhoto = readRecipePhoto(personalRecipeId, storage);
      if (photoFile && !photoPermission) throw new Error("Confirm you have permission to use this photo.");
      const photo = photoFile ? await uploadRecipePhoto(personalRecipeId, photoFile, photoCredit)
        : existingPhoto && existingPhoto.attribution !== photoCredit ? { ...existingPhoto, attribution: photoCredit } : null;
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
          ...(batchBasis ? { inferredBatchBasis: batchBasis } : {}),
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
      const updated = next.recipes.find((record) => record.personalRecipeId === personalRecipeId);
      const updatedInput = updated?.revisions.find(({ recipe }) => recipe.identity.revisionId === updated.activeRevisionId)?.input;
      // Portion metadata alone does not change the food or the approved handling.
      if (batchBasis && updated && updatedInput && existing && prior &&
        JSON.stringify([prior.title, prior.sourceUrl, prior.ingredients, prior.activeMinutes, prior.totalMinutes, prior.storageNotes, prior.mealRoles]) ===
        JSON.stringify([updatedInput.title, updatedInput.sourceUrl, updatedInput.ingredients, updatedInput.activeMinutes, updatedInput.totalMinutes, updatedInput.storageNotes, updatedInput.mealRoles])) {
        const review = loadPrepReviews().find(({ recipeId, revisionId }) => recipeId === personalRecipeId && revisionId === existing.activeRevisionId);
        if (review) savePrepReviews([{ ...review, revisionId: updated.activeRevisionId }]);
      }
      setRecipeInCollection(personalRecipeId, inPlan && batchBasis?.portionRole !== 'side', storage);
      if (photo) saveRecipePhoto(personalRecipeId, photo, storage);
      onSaved(next);
      setMessage(
        inPlan && batchBasis?.portionRole !== 'side' ? `${title} is ready for fresh-meal planning.` : `${title} was saved in My Recipes.`,
      );
      reset();
      setOpen(false);
      focusLibrary(personalRecipeId);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The recipe could not be saved.",
      );
    } finally { setSaving(false); }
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
      setMessage("Recipe removed from My Recipes.");
      focusLibrary(null);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Recipe could not be removed.",
      );
    }
  };
  const recipes = activePersonalRecipes(library);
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
      const next = saveIngredientDefinition(appStorage(), canonicalIngredients, {
        id, displayName: name, aliases: [], baseUnit: ingredients[index].unit,
        variants: [{ id: variantId, label: 'Household default', form: 'household-defined' }],
      });
      onSaved(next);
      updateRow(index, { ingredientId: id, variantId });
      setIngredientQueries((current) => ({ ...current, [index]: "" }));
      setMessage(
        `${name} was added to your ingredients.`,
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

  if (cooking) return <LibraryCookingGuide recipe={cooking} ingredients={personalIngredientCatalog(library,canonicalIngredients)} onClose={()=>setCooking(null)}/>
  if (!open)
    return (
      <section className="personal-recipe-entry">
        <div className="library-toolbar">
          <span className="library-count">{recipes.length} {recipes.length === 1 ? "recipe" : "recipes"}</span>
          <div className="personal-library-actions">
            <button type="button" className="primary" ref={addButton} onClick={() => {
              reset();
              setOpen(true);
              setMessage(null);
              focusEditor();
            }}>Add recipe</button>
            <ActionMenu label="Library options" className="library-menu">
              <button type="button" disabled={!recipes.length} onClick={() =>
                download(exportPersonalRecipeLibrary(library), "recipe-lab-personal-recipes.json")
              }>Export JSON</button>
              {!recipes.length ? <small>Add a recipe to enable export.</small> : null}
            </ActionMenu>
          </div>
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
              const id = record.personalRecipeId;
              const recipe = recipes.find(({ identity }) => identity.recipeId === id)!;
              const guidance = recipe.output.planningGuidance;
              const basis = guidance.inferredBatchBasis;
              const servings = basis ? guidance.defaultMealPortions : recipe.output.sourceServing.servingsPerRecipe;
              const estimate = basis && servings ? estimateBatchNutrition(recipe, 1, servings) : null;
              const minutes = recipe.effort.totalMinutes.value;
              return (
                <article className="library-card" key={id}>
                  <header className="recipe-card-heading">
                    <RecipeThumbnail recipeId={id} showAttribution/>
                    <div className="recipe-card-title">
                      <h2>{recipe.identity.title}</h2>
                      <ul className="recipe-meta">
                        {minutes !== null ? <li>{minutes} min</li> : null}
                        {servings !== null ? <li>{basis ? `${servings} ${basis.portionRole} planning portions` : `${servings} ${servings === 1 ? "serving" : "servings"}`}</li> : null}
                        <li className="recipe-roles">{recipe.mealRoles.primary.join(" / ")}</li>
                      </ul>
                      <span className="collection-state">{isInPlanningCollection(id) ? "In planning collection" : "Library only"}</span>
                      {basis && servings && estimate && <details>
                        <summary>Nutrition and yield</summary>
                        <p>Publisher yield: {recipe.output.sourceYield.label}. Inferred nutrition basis: {basis.servings} servings per batch{basis.confidence === 'working-estimate' ? ' (lower-confidence working estimate)' : ' (household estimate)'}.</p>
                        <p>{estimate.originalBatch.map((value, index) => value === null ? null : `${Number(value.toFixed(1))} ${['kcal', 'g protein', 'g carbs', 'g fat', 'g fiber'][index]}`).filter(Boolean).join(' · ')} per original batch</p>
                        <p>{estimate.perPortion.map((value, index) => value === null ? null : `${Number(value.toFixed(1))} ${['kcal', 'g protein', 'g carbs', 'g fat', 'g fiber'][index]}`).filter(Boolean).join(' · ')} per planning portion</p>
                        {basis.batchVolumeCups !== null && <p>{basis.batchVolumeCups} cups per original batch, approximately {Number((basis.batchVolumeCups / servings).toFixed(2))} cups per planning portion.</p>}
                      </details>}
                    </div>
                  </header>
                  <div className="recipe-card-actions">
                    <button type="button" onClick={()=>setCooking(recipe)}>Start cooking</button>
                    <button type="button" className="primary" ref={(button) => {
                      if (button) editButtons.current.set(id, button);
                      else editButtons.current.delete(id);
                    }} onClick={() => startEdit(id)}>Edit recipe</button>
                    {!recipe.source.canonicalUrl.includes('.invalid/') ? <a className="inline-action" href={recipe.source.canonicalUrl} target="_blank" rel="noreferrer">Original recipe</a> : null}
                  </div>
                  <RecipeNotes recipeId={id} onSave={() => onSaved({ ...library })}/>
                  <ActionMenu label="Recipe options" className="recipe-options">
                    <details className="recipe-history">
                      <summary>History</summary>
                      <ol>
                        {[...record.revisions].reverse().map(({ input, recipe: revision }) => (
                          <li key={revision.identity.revisionId}>
                            <strong>{input.title}</strong>
                            <span>{new Date(input.updatedAt).toLocaleDateString()} · Version {input.revision}</span>
                          </li>
                        ))}
                      </ol>
                    </details>
                    {deleteId === id ? (
                      <div className="recipe-delete-confirm">
                        <p>{appStorage().getItem(sharedRecipeCatalogKey) === 'true' ? 'Remove this recipe from both accounts’ shared library?' : 'Remove this recipe from your library?'}</p>
                        <button type="button" className="danger" onClick={() => remove(id)}>Confirm delete</button>
                        <button type="button" onClick={() => setDeleteId(null)}>Keep recipe</button>
                      </div>
                    ) : (
                      <button type="button" className="danger" onClick={() => setDeleteId(id)}>Delete recipe…</button>
                    )}
                  </ActionMenu>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="library-empty">
            <span className="recipe-thumbnail recipe-photo-placeholder" aria-hidden="true"/>
            <h2>Keep the recipes you love</h2>
            <p>Save a recipe link or add one of your own. Choose which dishes to include in your weekly plans.</p>
          </div>
        )}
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
          <h2 id="personal-recipe-title" tabIndex={-1} ref={editorHeading}>
            {editingId ? "Edit recipe" : "Add recipe"}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            reset();
            focusLibrary(editingId);
          }}
        >
          Cancel
        </button>
      </div>
      <p className="field-hint">Use Plan’s prep review before scheduling this recipe for leftovers or make-ahead meals.</p>
      <div className="cycle-fields recipe-url-fields">
        <label>Recipe source URL <input type="url" value={sourceUrl} placeholder="https://…" onChange={(event) => {
          sourceAttempt.current += 1;
          setReadingSource(false);
          setSourceUrl(event.target.value);
          setNutritionConfirmed(false);
          setReportedTimes(undefined);
          setNutrients({});
        }}/></label>
        {!editingId ? <>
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
        <label className="check-label"><input type="checkbox" checked={Boolean(batchBasis)} disabled={!nutritionConfirmed && !batchBasis} onChange={(event) => setBatchBasis(event.target.checked ? {
          servings, sourceYieldMin: servings, sourceYieldMax: servings, batchVolumeCups: null,
          confidence: 'household-estimate', portionRole: 'main',
        } : undefined)}/> Use an inferred nutrition batch basis</label>
        {batchBasis && <fieldset>
          <legend>Inferred batch basis and original yield</legend>
          <p>The nutrition above is per publisher serving. Output portions are the household planning yield.</p>
          {([['servings', 'Inferred nutrition servings per batch'], ['sourceYieldMin', 'Publisher yield minimum'], ['sourceYieldMax', 'Publisher yield maximum']] as const).map(([key, label]) => <label key={key}>{label}
            <input type="number" min="1" max="100" value={batchBasis[key] || ''} onChange={(event) => setBatchBasis({ ...batchBasis, [key]: Number(event.target.value) })}/>
          </label>)}
          <label>Nutrition basis confidence<select value={batchBasis.confidence} onChange={(event) => setBatchBasis({ ...batchBasis, confidence: event.target.value === 'working-estimate' ? 'working-estimate' : 'household-estimate' })}>
            <option value="household-estimate">Inferred household estimate</option><option value="working-estimate">Inferred working estimate (lower confidence)</option>
          </select></label>
          <label>Planning portion type<select value={batchBasis.portionRole} onChange={(event) => setBatchBasis({ ...batchBasis, portionRole: event.target.value === 'side' ? 'side' : 'main' })}>
            <option value="main">Main-meal portion</option><option value="side">Side portion only</option>
          </select></label>
          <label>Publisher batch volume (cups)<input type="number" min="0.01" step="any" value={batchBasis.batchVolumeCups ?? ''} onChange={(event) => setBatchBasis({ ...batchBasis, batchVolumeCups: event.target.value === '' ? null : Number(event.target.value) })}/></label>
        </fieldset>}
      </details> : null}
      <fieldset className="cycle-fields recipe-photo-fields" disabled={saving}>
        <legend>Recipe photo</legend>
        {editingId ? <RecipeThumbnail recipeId={editingId}/> : null}
        <label>{editingId ? "Upload or replace photo" : "Upload a photo"}
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { setPhotoFile(event.target.files?.[0] ?? null); setPhotoPermission(false); }}/>
        </label>
        <small>JPEG, PNG, or WebP up to 5 MB.</small>
        {photoFile ? <label className="check-label"><input type="checkbox" checked={photoPermission} onChange={(event) => setPhotoPermission(event.target.checked)}/> I own this photo or have permission to use it</label> : null}
        <label>Photo credit or source (optional)<input maxLength={300} value={photoCredit} onChange={(event) => setPhotoCredit(event.target.value)}/></label>
      </fieldset>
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
          const matches = ingredientCatalog.filter(isSelectableIngredient).filter(
            (item) =>
              !query ||
              [item.displayName, ...item.aliases].some((name) => name.toLowerCase().includes(query)) ||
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
                Preparation (optional)
                <input aria-label={`Ingredient ${index + 1} preparation`} value={row.preparation ?? ''} onChange={(event) => updateRow(index, { preparation: event.target.value || null })} maxLength={160}/>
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
              {query && !ingredient && !matches.length && suspiciousIngredientName(query) ? <small>Search using the ingredient name alone. Keep the original wording and enter the amount and preparation separately.</small> : null}
              {query && !suspiciousIngredientName(query) && (!ingredient || matches.length === 0) ? (
                <small>
                  No matching ingredient.{" "}
                  <button
                    type="button"
                    onClick={() =>
                      addCustom(index, ingredientQueries[index].trim())
                    }
                  >
                    Add “{ingredientQueries[index].trim()}” {appStorage().getItem(sharedRecipeCatalogKey) === 'true' ? 'to the shared recipe library' : 'privately'}
                  </button>{" "}
                  with the selected unit.
                </small>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="personal-confirmations">
        <label className="check-label"><input type="checkbox" disabled={batchBasis?.portionRole === 'side'} checked={inPlan && batchBasis?.portionRole !== 'side'} onChange={(event) => setInPlan(event.target.checked)}/> Include in weekly planning</label>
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
            This confirms the recipe details for fresh meals only.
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
            focusLibrary(editingId);
          }}
        >
          Cancel
        </button>
        <button
          className="primary"
          type="button"
          disabled={
            saving || (photoFile !== null && !photoPermission) ||
            !title.trim() ||
            !description.trim() ||
            !roles.length ||
            !confirmed ||
            !servings || !totalMinutes || activeMinutes === null || totalMinutes < activeMinutes ||
            ingredients.some(({ ingredientId, variantId }) => !ingredientId || !variantId)
          }
          onClick={() => void save()}
        >
          {saving ? "Saving recipe…" : "Save recipe"}
        </button>
      </div>
    </section>
  );
}
