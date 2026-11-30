# Bulk recipe ingestion

The first batch adds 128 source-linked recipes to the original 25. The checked-in [batch](../src/data/bulkRecipeBatch.json) and [audit](data/BULK_RECIPE_IMPORT.json) are the inputs to the public app and the record of admissions and rejections. The pilot remains a fixed snapshot for earlier reports.

| Source | Added | Reuse and provenance |
| --- | ---: | --- |
| Health Canada | 26 | First-party Food Guide Kitchen pages, limited to non-commercial use under the [Canada.ca terms](https://www.canada.ca/en/transparency/terms.html). The collector excludes externally credited and permission-only records. |
| Wikibooks Cookbook | 102 | The [Wikibooks copyright policy](https://en.wikibooks.org/wiki/Wikibooks:Copyrights) and each saved page footer identify CC BY-SA 4.0. Each imported recipe links to its original page and the attributed revision. Recipe Lab normalized quantities, added meal categories, and omitted directions and imagery. The adapted Wikibooks recipe records in the batch are licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). This notice applies to those records and their adapted data, alongside the separate terms on the Health Canada subset. |

[TheMealDB's official API](https://www.themealdb.com/api.php) is suitable for testing integrations. Its [terms](https://www.themealdb.com/terms_of_use.php) permit copying from official endpoints and expressly qualify third-party material. Provenance and missing yield or timing make its collection unsuitable for unrestricted bulk import here. The MyPlate mirror exposes ingredients, contributor credits and nutrition via its [API](https://myplate.food/api), but its feed includes third-party adaptations and frequently lacks structured timing. The overall collection label cannot establish the status of a particular adaptation. Schema.org Recipe metadata is useful for extraction when the publisher permits reuse. Markup alone does not grant permission.

## Repeat the import

With Node 22+, project dependencies, and curl available, run from the repository root.

```sh
node scripts/fetch-food-guide.mjs /tmp/recipe-lab-food-guide
node scripts/fetch-wikibooks.mjs /tmp/recipe-lab-wikibooks
node scripts/import-recipe-batch.mjs /tmp/recipe-lab-food-guide /tmp/recipe-lab-wikibooks 2026-11-29 --check
node scripts/import-recipe-batch.mjs /tmp/recipe-lab-food-guide /tmp/recipe-lab-wikibooks 2026-11-29 --write
npm run check
```

The collectors cache the raw pages outside the repository. The Wikibooks export is pinned to a [dataset revision](https://huggingface.co/datasets/gossminn/wikibooks-cookbook/tree/49fb73ea07d2a1380c15197db5589934937457ed). Retain the Canada cache to replay this batch exactly. Use a new cache for a deliberate source refresh and review the diff before replacing shipped records. The importer checks original page identity, license or reuse policy, exact serving counts, times, ingredient evidence, and duplicate signatures. When timing is only reported as a total, the prep and cook split remains null. Canada.ca totals are the sum of the published components. The upper end of a published time range is used for planning, with the original wording retained.

Canonical matches require a compatible unit dimension and identified form. Other ingredients get deterministic catalog IDs for the normalized name and unit family. They use the same ingredient contract as private ingredients. Unparsed measures and ingredient choices retain their original lines and need review. The batch contains 102 dinner, 12 lunch, and 14 breakfast entries. Meal categories are browsing suggestions and include dishes that may need household-confirmed sides or serving sizes. Verified vegetarian tags are carried from the sources. Ingredient lists alone do not establish vegetarian, storage, or office-lunch suitability. The batch preserves verified per-serving carbohydrates, sugar, and protein for Brown Rice with Ground Turkey. An invalid cholesterol value was omitted. Other nutrition and all publisher ratings in this batch remain unknown. Household ratings are stored separately.

The app imports the fixed batch at build time, searches across it and the pilot, and filters out excess rendered cards. The existing review screen pre-fills its facts for explicit fresh-use enablement. The generator parses its planning request once for candidate enumeration and distributes the fresh-route budget across meal slots. This batch grants no storage, packing, or reheating approval.

To approach 500 records, add explicitly attributed source adapters or widen the Wikibooks selection to more exact safe time formats and meal categories. Review the machine-readable rejection report before broadening any rule. Preserve stable public IDs and retain any already-published rows unless an explicit correction or removal is justified, since household preferences and saved snapshots can refer to them.
