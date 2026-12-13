# Prompt resources

Server model instructions live here as UTF-8 JSON strings. JSON preserves significant leading/trailing whitespace and newlines independently of checkout line endings. Edit the values, not the loaders; do not trim, reflow or unify wording as part of a refactor.

| Resource | Caller | Substitutions |
| --- | --- | --- |
| `server/board.json` | `apps/server/src/provider.ts`: board instructions, picture addendum, translation | None; the picture addendum starts with a newline |
| `server/pictures.json` | `apps/server/src/pictures/provider.ts`: analysis, selection, color illustration generation and review | `visualRules` in selection/review; `look` and JSON-serialized `concept` in generation |
| `server/preparation.json` | Compact initial boards, full draft supplements and scoped batch picture selection | Product drafts omit the artwork inventory. In `compact` and `concepts`, an explicit `{{concepts}}` expands the reviewed keys for experiments and older saved prompts. |
| `server/speech.json` | `apps/server/src/synthesis.ts`: Realtime speech instructions | `language` |

`apps/server/src/prompt-resources.ts` checks required text and template fields at initialization. `{{field}}` substitution runs once with a callback, so dollar signs and template-looking text in supplied values remain literal. Request data stays in its existing JSON user message; schemas, models, options, consent, cache versions and UI labels remain with their existing owners.

Only `apps/server/src/prompts.ts` imports these resources. Static JSON imports work in `tsx` and tsup embeds them in the Node ESM output copied by Docker. No resource reads depend on the runtime working directory or source tree.

Provider tests use mocked transports to verify request data, configured models, structured output, image options, and cancellation without live inference. Resource tests protect literal substitutions and clear failures; the bundle test runs outside the checkout to verify embedded resources and the shared/server import boundary. Review wording changes directly in the JSON diff. Run `npm run check`, the starter board and conversation browser tests, and web/iOS/Android exports when changing the loading boundary.
