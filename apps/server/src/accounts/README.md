# Accounts and private backups

`routes.ts` owns `/api/account`, `firebase.ts` verifies identity, and `store.ts` owns PostgreSQL persistence. Firebase provides identity only: no Firestore or Firebase Storage. The [client services](../../../mobile/src/services/README.md) own required account entry, sync scheduling, and device credentials. Shared payloads and three-way merge behavior are defined in `packages/core/src/account.ts`.

## Configuration and identity

`src/index.ts` requires Firebase and PostgreSQL, then checks schema compatibility before listening. The local launcher supplies both dependencies and applies [migrations](../../migrations/README.md). Hosted production rejects all emulator settings.

Hosted identity needs public `FIREBASE_PROJECT_ID`, `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, and `FIREBASE_AUTH_DOMAIN`, plus operator-managed application default credentials for Admin verification. `FIREBASE_AUTH_PROVIDERS` selects Google/email methods and rejects unsupported providers. Google uses `FIREBASE_GOOGLE_WEB_CLIENT_ID` / `FIREBASE_GOOGLE_IOS_CLIENT_ID`. Provision Google outside the application. `firebaseConfig` validates this contract and rejects emulator settings in production.

Only Google and email/password Firebase authentication can establish or refresh an app session. Provider configuration and ID-token verification both enforce this boundary.

Accounts have internal UUIDs and unique Firebase project/UID mappings. Emails are contact/display data, never backup identity or merge keys. Linking a provider requires proof of the existing identity; a credential owned by another Firebase user must be resolved by signing into that account. Verification checks project, signature, expiry, disabled/deleted users, and revocation.

## Session and API boundaries

- `GET /api/account/config` returns public client settings. Hosted passwords stay with Firebase. Only a `NODE_ENV=development` API using the Auth emulator and password provider includes `developmentAccount` public fixture credentials; API startup provisions that verified identity if absent. See [local test sign-in](../../../../scripts/README.md#development-launcher) for its use and persistence. Release clients never show the shortcut.
- `POST /session` exchanges a Firebase ID token for a private owner. Only registered identities with a linked sign-in provider are accepted, and exchanges require authentication within five minutes. Anonymous tokens and old guest cookies are rejected. Native requests subsequently use refreshed bearer tokens.
- Browser authentication uses one 14-day opaque `__session` cookie, HttpOnly, SameSite=Strict, Secure in production, scoped to `/api`. PostgreSQL stores the Firebase session token and CSRF state; no JWT is carried in the browser cookie. Firebase Hosting forwards this single cookie. Login atomically consumes the previous browser binding and retains its CSRF token. Authenticated mutations read the token and CSRF binding together. Logout revokes only that login.
- Browser mutations require the server-side token bound to `__session` from `GET /csrf`, the app header, and exact allowed-origin checks. Bearer requests do not use browser cookie authority. The expected-account header rejects cross-tab account changes.
- `GET /session`, `POST /logout`, `POST /delete`, `GET/POST /backup`, and `GET/POST /assets/:hash` complete the API under `/api/account`. Responses are `no-store`; errors are sanitized. Email verification gates backup access only. AI requires a registered account; email verification is required only for backups. Shared access checks also protect AI jobs, cancellation and personal generated media.

## Backup persistence

New account provisioning atomically creates the three six-card examples defined in core's `starterBoards.ts`: **Farm Animals** (Horse, Pig, Goat, Chicken, Sheep, Cow), **Rainbow** (Red through Purple), and **Shapes** (Circle, Triangle, Square, Rectangle, Diamond, Heart). They are ordinary editable/deletable English boards with fresh account-owned IDs and built-in symbols; pictures require no download or AI request. Existing accounts, including intentionally emptied libraries, are never seeded again.

The untouched initial snapshot uses revision zero. `POST /session` includes it as `starterSnapshot` so registration and first provider sign-in can open usable boards before email verification. Repeated exchanges return the same snapshot until the first backup write advances the revision. No user-authored backup enters this response; verified backup routes remain the only way to retrieve private edits and media. [Client installation](../../../mobile/src/services/README.md#accounts-and-sync) preserves local changes during repeated authentication.

Backups include boards, personal photos, illustrations, and downloaded speech. They are visible to the server operator and are not end-to-end encrypted. The [client account service](../../../mobile/src/services/README.md#accounts-and-sync) owns automatic backup after verified sign-in. Device settings, consent, favorites, play history, drafts, and undo remain local. Account sign-out preserves downloaded data.

The account row is locked before revision, completeness, and quota checks. Stale writers receive HTTP 409. Limits are 500 boards, 10 MB per asset, and 256 MB of private assets per account. Assets are owner-scoped even for identical bytes; unreferenced uploads count against quota until deletion. Snapshots have a relational revision and JSONB boards/manifest; immutable bytes currently live in `bytea`. There is no automatic eviction or history UI.

## Deletion

Deleting requires fresh proof of the same Firebase UID within five minutes. It removes the Firebase login globally and this server's private backup; private job/batch records and cache metadata are removed too. The worker deletes unowned private media; [service-wide speech](../hosting/README.md#storage-and-deletion), approved public generic assets and downloaded device copies remain. GCS soft deletion retains a seven-day recovery window.

Deletion intent commits atomically, blocks backup access immediately, and queues cleanup. The shared worker retries Firebase/PostgreSQL/media cleanup through local polling or five-minute scheduled maintenance. A minimal project/UID tombstone with no email or media prevents a racing request from recreating the account.

See [service validation](../../../../tests/README.md#service-tests) for disposable PostgreSQL and Firebase-emulator checks. Emulator tests do not establish real provider consent or device SecureStore behavior.
