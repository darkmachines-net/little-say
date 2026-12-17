# Little Lab

## Experiment runner

Use [runExperiment](runner.ts) with a validated [RunSpec](contracts.ts), a provider environment and a local store. Picture and speech runs can use a fixed draft without calling the board provider. Each run has its own media under ignored artifacts/board-lab/. Use the offline environment for tests. Live runs can incur charges.

The pictures stage accepts a panel of reviewed candidates for each fixed tile through `candidateSets`. A matching run records the choices and artwork without generating images, searching the catalog or reusing a previous run. Provider failures can include the HTTP status. Raw response bodies stay out of snapshots.

Forced images keep their provenance through speech and partial runs. Resolving them again applies the normal picture policy. A matching-only snapshot retains its candidate sets on replay.

Run npm test -- scripts/board-lab/runner.test.ts for network-free provider, media, cancellation and snapshot checks.

## Evaluation suite

**Batch evaluations are live and billable by default.** `npm run eval:boards` runs all suites without a confirmation prompt. The CLI reads the same development environment as the server and prints the scope before starting. Try a single case first. Compare named candidates stored in the local configurations directory. The reserved name `default` resolves the current product configuration.

```sh
npm run eval:boards -- --suite boards --case "Six farm"
npm run eval:boards -- --suite boards --case Variety
npm run eval:boards -- --suite boards --case Regression
npm run eval:boards -- --suite pictures --case "Visual matches"
npm run eval:boards -- --suite pictures --case construction --fresh
npm run eval:boards -- --config candidate --baseline default --suite boards --case multilingual --repeat 3 --judge
```

Choose `boards`, `pictures`, `speech` or `complete` with `--suite`. The case filter matches a case-insensitive name substring. A conversation includes all its follow-ups and uses independent history per variant and repeat. Picture and speech cases start with fixed drafts. Each repeat starts from isolated storage. Fresh generation is useful for prompt comparisons where product assets would normally win. A baseline is generated again for each repeat.

Dataset v4 compares canonical language tags and checks shared artwork using the same emoji and visual feature rules as the product. Two groups of single-turn board cases request one draft per configuration and repeat. Neither group invokes image or speech generation. Leave `--judge` off for deterministic grading only.

- [Variety](variety.ts) covers 24 topics, including colors, animals, foods, directions, vehicles, letters, quantities, requests and routines. It checks order, grouping, speech, picture concepts and language switching. A full English alphabet should prompt a clarification about the 24-tile limit. A shorter range should produce the requested letters. Open topics allow multiple answers. The category checks sample familiar examples, so review every tile for relevance and age suitability before accepting a prompt.
- [Regression](regressions.ts) covers 20 previously missed cases involving assigned voices, translations, distinct meanings, picture exceptions, eligibility for bundled artwork, counts and clarification.

The whole `boards` suite runs 60 turns across 56 cases, including edits, photo retention and follow-ups. The existing `eval:ai` command keeps its original selection.

The fixed farm and ambiguous picture cases also check the reviewed library source for each tile and flag unnecessary provider work under normal reuse. `--fresh` skips these two reuse checks. Compare pass rates within the same dataset version. Reports saved before version tracking appear as v1.

**Visual matches** tests ten choices in a single matching request using previously reviewed artwork. Candidate names are hidden from the model. The matcher must reject a similar machine with the wrong working parts, a milk jug when a glass is requested, or a picture missing a required detail. This case always uses the fixed images, including with `--fresh`. It never generates new images, speech or model grades. The snapshot contains the candidate images and selection. A deliberate “No match” is a complete decision.

`--judge` adds billable model grading for complete results. Visual scores require actual image evidence. An HTTP 401 from a board, picture or grading model stops the batch after saving the affected run, since every configuration shares the same development key. For workflow tests, `npm run eval:boards -- --offline` uses fixtures without credentials and rejects `--judge`. Existing commands with `--live` still work.

Read JSON reports under `artifacts/board-lab/reports/`. Missing measurements stay distinct from failed checks. Comparisons track changes in shared deterministic criteria. A tie requires the same checks on both sides. Incomplete comparisons, interrupted work, judge failures and failed live candidate checks set a nonzero exit status. The compatibility commands [eval:ai and eval:pictures](../../tests/README.md#live-ai-and-device-validation) retain their existing entry points.

The optional live judge receives anonymous outputs in randomized order with actual artwork for visual grading. Its independent versioned rubric and model live in `grading.ts`. Scores are advisory and excluded from pass rates. Compare them against manual ratings on the same cases before adopting a threshold.

Score **Parent reply** separately for boards and complete runs. Check whether the explanation answers the adult briefly and accurately in the language of their request, even when the board uses another language. A clarification should explain the constraint and ask a useful question. Rubric v2 applies the same criterion to generated replies. Fixed media inputs skip it.

Listen to the clips and grade pronunciation, meaning and usability. The automated speech checks cover exact transcript matching and media integrity. They cannot establish pronunciation or child comprehension.
