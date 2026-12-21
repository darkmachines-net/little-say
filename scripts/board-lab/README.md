# Little Lab

Run `npm run lab:boards` from the repository root after `npm ci` with Node 24. Open the printed loopback URL. The process owns a free port. No app, account, Docker, Firebase or database is involved.

**The playground starts in live mode.** It uses a [local development key](../README.md) and the product model settings from the development environment. Keep AI enabled and disable `AAC_AI_FIXTURES`. The image generation switch is respected. Starting the lab and editing settings make no model calls. Confirming a live run can incur charges, including for matching and validation. Stopping cannot reverse work already accepted by a provider. Only use synthetic or deliberately shareable examples. Local history includes unredacted scenario text and generated content.

**Automated tests use offline fixtures** without loading local credentials. To reproduce that mode manually, run `npm run lab:boards -- --offline`. Fixtures use deterministic samples, bundled assets, geometric markers and tones. They exercise the workflow without measuring model quality.

## Playground

Choose a stage across the top. Switching stages never calls a provider. The left pane shows the relevant models and an editable prompt. Click any named prompt fragment to edit it directly. **Preview prompt** shows substitutions for the focused tile. **Reset prompt** restores only that fragment. All stages contribute to the same configuration. An unfinished template blocks the stages that use it. Independent stages can run with the last valid settings for that section.

Each model menu includes a local shortlist for its stage, your development default and IDs from saved configurations. Choose **Custom model…** to enter another ID. When a listed model requires reasoning, choosing it raises `none` to `low`. The menus use the [OpenAI model catalog](https://developers.openai.com/api/docs/models) as a reference. They do not check your account's access.

In **Speech** and the speech settings under **Full pipeline**, the **Voice** menu lists the [built-in Realtime voices](https://developers.openai.com/api/docs/guides/realtime-conversations#voice-options) along with your development default and saved voice IDs. Choose **Custom voice…** to enter another ID. Changing voices marks existing clips as stale. Use **Generate speech** to try a voice on the same tiles.

| Workspace | Input and behavior |
|---|---|
| **Tile selection** | Type a parent request, set language tags (default first) and choose a picture preference. Generate a draft with translations and picture concepts. Use the follow-up field to refine it or answer a clarification. |
| **Picture selection** | Choose an input board and source policy. Edit the visual rules and matching instructions. Normal resolution can reuse prior artwork or generate a new picture and validate it. |
| **Image generation** | Inspect a tile, edit its concept or picture instruction and try a generation template or color illustration brief. Generation always bypasses matching and previous artwork. The validator uses the shared matching instructions. |
| **Speech** | Choose a language or all variants, edit the spoken text and try different instructions, models or voices. Fixed-language tiles keep their own speech. **Force new clips** bypasses cached and bundled audio. |
| **Full pipeline** | Generate a board and its media together. Select the settings section you want to edit. **Edit existing board** loads a synthetic original and prefills an editable request. The original board stays fixed across turns. |

New experiments inherit the [server generation defaults](../../apps/server/README.md#configuration). **New board format** starts on **Compact**. Edit **New board** to change that first prompt. The [prompt reference](../../prompts/README.md) describes optional catalog expansion in saved or custom prompts. Select **Full** to compare the same initial request using the longer format. **Board rules** and the other full-format fragments control edits, follow-ups and clarification answers in either mode. The preview expands the selected editor's instructions. Run history records the prompt used for the actual turn. Older v1 configurations without a format reopen in full mode.

The media stages use the current draft when available. **Input board** also offers editable samples, so a media experiment can start without generating tiles. Each sample retains its own edits and results during the session. Switching back to tile selection restores your parent request. **New prompt** clears that request, conversation and current draft while preserving settings and the pinned baseline.

Media runs target the focused tile by default. Click a tile to inspect it and hear its clip. Check several tiles for a subset or select all tiles under **Run on**. Clearing the checks returns to the focused tile. The inspector opens as a drawer on smaller screens. A change to a relevant setting marks affected media stale. Rejected images remain available beside their fallback. Speech runs retain compatible forced images. A subsequent **Resolve pictures** run evaluates the normal source policy again for the selected tiles.

Pin a baseline and rerun the candidate to compare. Click either board to inspect its tile, or switch between the two in the inspector. Baseline fields are read-only. Under **Save, load & export settings**, save a named configuration, export its JSON to import in another checkout or export the diff for review. These actions leave the [product prompts](../../prompts/README.md) unchanged. Use History to reopen snapshots, copy settings, replay, export JSON or delete one run and its media.

## Evaluation suite

**Batch evaluations are live and billable by default.** `npm run eval:boards` runs all suites without a confirmation prompt. The CLI reads the same development environment as the playground and prints the scope before starting. Try a single case first. To compare configurations, save a named candidate in the playground. The reserved name `default` resolves the current product configuration.

```sh
npm run eval:boards -- --suite boards --case "Six farm"
npm run eval:boards -- --suite boards --case Variety
npm run eval:boards -- --suite boards --case Regression
npm run eval:boards -- --suite pictures --case "Visual matches"
npm run eval:boards -- --suite pictures --case construction --fresh
npm run eval:boards -- --config candidate --baseline default --suite boards --case multilingual --repeat 3 --judge
```

Choose `boards`, `pictures`, `speech` or `complete` with `--suite`. The case filter matches a case-insensitive name substring. A conversation includes all its follow-ups and uses independent history per variant and repeat. Picture and speech cases start with fixed drafts. Each repeat starts from isolated storage. Fresh generation is useful for prompt comparisons where product assets would normally win. A baseline is generated again for each repeat.

Dataset v5 compares canonical language tags and checks shared artwork using the same emoji and visual feature rules as the product. Two groups of single-turn board cases request one draft per configuration and repeat. Neither group invokes image or speech generation. Leave `--judge` off for deterministic grading only.

- [Variety](variety.ts) covers 24 topics, including colors, animals, foods, directions, vehicles, letters, quantities, requests and routines. It checks order, grouping, speech, picture concepts and language switching. A full English alphabet should prompt a clarification about the 24-tile limit. A shorter range should produce the requested letters. Open topics allow multiple answers. The category checks sample familiar examples, so review every tile for relevance and age suitability before accepting a prompt.
- [Regression](regressions.ts) covers 23 cases involving fixed and switching speech, translations, distinct meanings, picture source inheritance and overrides, bundled artwork, counts and clarification.

The whole `boards` suite runs 63 turns across 59 cases, including edits, photo retention and follow-ups. The existing `eval:ai` command keeps its original selection.

The fixed farm and ambiguous picture cases also check the reviewed library source for each tile and flag unnecessary provider work under normal reuse. `--fresh` skips these two reuse checks. Compare pass rates within the same dataset version. Reports saved before version tracking appear as v1.

**Visual matches** tests ten choices in a single matching request using previously reviewed artwork. Candidate names are hidden from the model. The matcher must reject a similar machine with the wrong working parts, a milk jug when a glass is requested, or a picture missing a required detail. This case always uses the fixed images, including with `--fresh`. It never generates new images, speech or model grades. Open **Review** to see each set of candidates and the selection. A deliberate “No match” is a complete decision. Opening this result in **Picture selection** keeps the same candidates and reruns all decisions in one batch.

`--judge` adds billable model grading for complete results. Visual scores require actual image evidence. An HTTP 401 from a board, picture or grading model stops the batch after saving the affected run, since every configuration shares the same development key. For workflow tests, `npm run eval:boards -- --offline` uses fixtures without credentials and rejects `--judge`. Existing commands with `--live` still work.

Open **Evaluations** to inspect suite pass rates, per-case variation, latency in milliseconds, generation call counts, reported tokens and side-by-side outputs. Missing measurements stay distinct from failed checks. Comparisons track changes in shared deterministic criteria. A tie requires the same checks on both sides. Incomplete comparisons, interrupted work, judge failures and failed live candidate checks set a nonzero exit status. The compatibility commands [eval:ai and eval:pictures](../../tests/README.md#live-ai-and-device-validation) retain their existing entry points.

The optional live judge receives anonymous outputs in randomized order with actual artwork for visual grading. Its independent versioned rubric and model live in `grading.ts`. Scores are advisory and excluded from pass rates. Compare them against manual ratings on the same cases before adopting a threshold.

In **Review**, score **Parent reply** separately for boards and complete runs. Check whether the explanation answers the adult briefly and accurately in the language of their request, even when the board uses another language. A clarification should explain the constraint and ask a useful question. Rubric v2 applies the same criterion to generated replies. Fixed media inputs skip it.

Listen to the clips and grade pronunciation, meaning and usability. The automated speech checks cover exact transcript matching and media integrity. They cannot establish pronunciation or child comprehension.

## Ownership and validation

The local server and CLI call `runExperiment`. The runner validates versioned inputs, builds isolated provider instances and records outputs under ignored `artifacts/board-lab/`. Runs have independent media copies. Presets, reports and reviews are separate local records. Deleting a snapshot leaves summary grades and reviewer notes in place. Clear the corresponding local artifacts to remove those too. No files here are production inputs.

Maintain test scenarios and assertions beside the runner. Version the dataset and grader when changing the comparison contract. Use `npm run check` and `npm run test:lab` (requires Playwright Chromium). The browser test owns an isolated store, blocks live generation and uses genuine WAV playback.
