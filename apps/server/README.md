# API and web host

`src/index.ts` starts the API using shared PostgreSQL and Firebase configuration. `src/worker.ts` executes durable AI jobs and maintenance. `src/app.ts` serves the built browser app and registers [operation routes](src/hosting/README.md#durable-operations). `/api/health` reports status, AI availability and the app version. `/api/ready` verifies the additive migration prefix. Shutdown drains owned resources.

Registered account identities own server-funded AI requests. Owner checks protect jobs, cancellation and personal generated-media downloads, including direct Cloud Run URLs. Downloaded content remains available offline. [Account sessions](src/accounts/README.md) and the [shared hosting runtime](src/hosting/README.md) own these contracts; [client services](../mobile/src/services/README.md#accounts-and-sync) own sign-in and automatic backup behavior.

## Configuration

Use the [development launcher](../../scripts/README.md) for the complete local stack. It needs Node and Docker, with no cloud account. `docker compose up --build` starts PostgreSQL, Auth, migrations, API, worker and the built web app at localhost:8787. Development accounts/media persist in checkout-owned volumes; ordinary shutdown never deletes them. PostgreSQL is loopback-only.

| Variable | Contract |
| --- | --- |
| `OPENAI_IDENTITY_PROVIDER_ID` / `OPENAI_SERVICE_ACCOUNT_ID` | [Cloud Run worker federation](../../deploy/gcp/README.md#openai-workload-identity). Both values are required. |
| `AAC_OPENAI_KEY` / `OPENAI_API_KEY` | Local and self-hosted key settings, in priority order. Used when federation settings are absent. |
| `AAC_AI_FIXTURES=true` | Explicit local synthetic responses; forbidden in production |
| `AAC_AI_ENABLED=false` | Operator kill switch for API admission and worker claims |
| `OPENAI_DRAFT_MODEL` / `OPENAI_DRAFT_REASONING_EFFORT` | Initial preparation defaults to `gpt-6-luna` / `low` |
| `OPENAI_BOARD_MODEL` / `OPENAI_REASONING_EFFORT` | Refinements, translations, picture analysis and review default to `gpt-6-luna` / `low` |
| `OPENAI_PICTURE_MATCH_MODEL` / `OPENAI_PICTURE_MATCH_REASONING_EFFORT` | Picture selection and generated-image validation default to `gpt-6-luna` / `low` |
| `OPENAI_SPEECH_MODEL` / `OPENAI_SPEECH_VOICE` | `gpt-realtime-2.1-mini` / `marin` |
| `OPENAI_IMAGE_MODEL`, `AAC_IMAGE_GENERATION` | [Picture provider settings](src/pictures/README.md) |
| `MEDIA_DIRECTORY` / `MEDIA_BUCKET` | Local disk / private GCS objects; metadata stays in PostgreSQL |
| `HOST` / `PORT` | API listener; launcher supplies the selected trusted LAN address |
| `ALLOWED_ORIGINS` | Exact comma-separated browser origins; never `*` for authenticated use |
| `WEB_ROOT` | Optional browser export; image uses `/app/web` |
| `FIREBASE_*`, `PG*` | Required [identity](src/accounts/README.md) and [database](migrations/README.md) settings |

The standalone entry loads root/working-directory `.env` files. Production rejects emulator and fixture settings. Server secrets never belong in `EXPO_PUBLIC_*`, bundles, responses or logs. `src/openai-auth.ts` shares an in-memory token source across board, picture, and Realtime speech requests. Local Firebase emulation needs no credentials.

New prepared boards use a [compact provider response](src/compact-board.ts). The server sends the ordered language defaults once in `defaultsUnlessOverridden`, with the primary language first. Explicit language requests take precedence. Each switching card must supply exactly one variant per board language. The server puts the primary label and speech first and keeps the other variants as translations. Fixed voices retain their assigned language. The server validates the expanded board before publishing it.

A saved board, conversation draft or nonempty history selects the full response format, including answers to clarification questions. These requests retain the original language profile. An empty history with no draft still starts a new board. Both response formats require a nonempty explanation and enforce the same length limit as the core validator. Invalid replies fail the request without an automatic retry or model escalation. Client-facing board schemas retain their existing shapes.

Both response formats use the same [picture selection and reuse rules](src/pictures/README.md#board-pictures).

## Processing and retention

`provider.ts` sends parent prompts and necessary board text through Structured Outputs with `store:false`. Personal photos and local paths are excluded from AI requests. There is no microphone upload/transcription endpoint. Logs exclude prompts, boards, credentials and provider bodies. Provider retention follows [OpenAI data policies](https://developers.openai.com/api/docs/guides/your-data).

Generated speech is reused across accounts through the [service-wide cache](src/hosting/README.md#storage-and-deletion); authenticated requests grant access to the reused clip. Immutable digests and existing download routes are preserved. JSON indexes, job/batch state and generic metadata live in PostgreSQL, binary generated media in the selected object store. Private backup bytes remain in PostgreSQL.

## Deployment

[GCP operations](../../deploy/gcp/README.md) owns Terraform, bootstrap, credentials, recovery and launch acceptance. The application image is shared by API, worker and migration job. Ordinary API startup never migrates. The protected [release toolkit](../../scripts/release/README.md) deploys backend before mobile/OTA.

The homepage `/` and app `/app` share an origin with separate entries. Visit the browser app online before testing offline. Service-worker updates wait for parent action. Browser storage belongs to its origin, so development and production libraries are separate.
