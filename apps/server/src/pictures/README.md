# Picture catalog and durable jobs

`catalog.ts` searches licensed metadata and downloads trusted artwork. `provider.ts` owns concept analysis, pixel review, and image generation. `jobs.ts` owns picture resolution and the immutable PNG cache. The [shared job repository](../hosting/README.md) owns scheduling, recovery and cancellation. Routes live in `../hosting/api.ts` and `../app.ts`. Payload schemas and source selection are in `packages/core/src/pictures.ts`. [Client services](../../../mobile/src/services/README.md#picture-drafts) own revision-safe drafts and offline downloads.

## Catalog and attribution

`npm run pictures:update` regenerates `data/catalog.json` through `scripts/update-picture-catalog.ts`. It pins Mulberry Symbols v3.6.1 at `9cbab9f400c5de44e2bc58839cca07294aadb086`. Mulberry color symbols are by Steve Lee and use [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

Preserve author, original source URL, license, and rasterization/padding notice on each asset and in parent-facing credits. Adapted artwork retains its license; pinned source URLs provide the original vectors.

Parent credits also acknowledge previously distributed OpenMoji 17.0.0 artwork by HfG Schwäbisch Gmünd and contributors (revision `f9fc506a3f913be9897ab0181d611d4c910a4104`, CC BY-SA 4.0).

Only catalog-owned URLs may be downloaded. Redirects and external SVG resources are rejected, sizes are bounded, and output is rasterized to PNG. First use of an uncached symbol outside the bundled seeds needs server access to GitHub. Library selection needs no OpenAI key; saved board PNGs work offline. The seed-generation and reviewed-import contracts live beside their scripts in `scripts/prepare-picture-seeds.ts` and `scripts/import-reviewed-picture-seeds.ts`.

## Board pictures

Cards inherit the board’s picture source unless they have an override. [Text-only edits](../provider.ts) preserve picture choices and pending replacements on retained cards. For unsaved cards, the server carries settings forward only when it can uniquely match the card across drafts.

The model assesses whether the proposed emoji conveys the requested meaning on this board. [Draft validation](../compact-board.ts) rules out automatic emoji use when a card has custom picture instructions or when the same icon represents different meanings or distinguishing features. Presentation variants count as the same icon. An explicit emoji source takes precedence.

In automatic mode the [resolver](../board-preparation.ts) checks for reusable artwork first. When none is available, it keeps an accurate emoji or looks for a suitable picture. The resolver compares the model’s English search term against the [reviewed catalog](data/reviewed-concepts.json) after drafting. A [match](../generic-concepts.ts) requires a unique English description or alias, approved features and no custom instruction. Catalog membership never determines emoji accuracy.

[Shared templates](../generic-content.ts) additionally require a standalone request, approved labels and speech in each language, and a single standard Unicode emoji per card. Localized labels do not identify artwork. Templates preserve the proposed symbol and its assessment together. An exact match reuses the whole board. A different request can receive a template as an example only if it uses approved vocabulary and explicitly names every subject on that template. Edits and clarification answers receive no examples.

## Protocol

The [server settings](../../README.md#configuration) control selection and validation. In batch matching, the provider accepts exactly one choice per card, either a candidate offered for that card or `null`. It maps the local candidate IDs back to the original catalog IDs before returning the result.

Board drafts include one aggregate picture batch identified by the request’s `preparationId`. [`../board-preparation.ts`](../board-preparation.ts) documents batch ownership, request retries, generic reuse and cancellation. [`packages/core/src/schema.ts`](../../../../packages/core/src/schema.ts) defines the proposal contract.

| Endpoint under `/api/pictures` | Responsibility |
| --- | --- |
| `GET /search`, `GET /library/:id` | Search metadata or download a selected licensed symbol |
| `POST /analyze`, `POST /review` | Analyze meanings or review actual board pictures |
| `POST /jobs`, `GET /jobs/:id`, `POST /jobs/:id/cancel` | Start, observe, or cancel durable work |
| `GET /batches/:id`, `POST /batches/:id/cancel` | Observe or cancel aggregate proposal picture work |
| `GET /assets/:digest.png` | Serve immutable verified PNG bytes |

A request UUID is bound to its payload, draft, and card identity; reusing it for changed content fails. Batch tiles distinguish lookup from generation. Cancellation removes queued work and attempts to abort active generation, which may already have incurred a charge. Restarted unfinished jobs become interrupted and require an explicit new attempt. Failures never automatically purchase another generation.

## Configuration and retention

`OPENAI_IMAGE_MODEL` defaults to `gpt-image-2.5-flare` with medium-quality, transparent, 1024-square PNG output. `AAC_IMAGE_GENERATION=false` disables new generation independently of catalog/analysis availability. The [shared runtime](../hosting/README.md#durable-operations) owns the account and service limits for parallel image generation. Backend keys never reach the client.

Runtime storage uses `MEDIA_DIRECTORY` or `MEDIA_BUCKET` for PNGs and PostgreSQL for private owner-bound descriptions/job state and shared approved generic metadata. [Storage/deletion](../hosting/README.md#storage-and-deletion) defines ownership and cleanup. Personal photos and their paths are excluded from picture requests; automatic account backups are a separate contract. Requests and provider bodies are not logged. AI routes require a registered account. Private assets and jobs require their owner; catalog access remains public.

Use [picture evaluation](../../../../tests/README.md#live-ai-and-device-validation) for billable visual checks. Model review and automated tests cannot establish whether a child understands a picture.
