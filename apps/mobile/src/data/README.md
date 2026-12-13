# Local library and media

`useLibrary` owns the in-memory library and one serialized write queue. First use saves an empty library with a language profile based on the device locale. [Account entry](../services/README.md#accounts-and-sync) supplies the initial board content. Storage adapters validate through core's `migrateLibrary`; corrupt or unreadable data produces a retryable load error rather than an empty replacement library.

| Operation | Visibility and failure contract |
| --- | --- |
| `change(update)` / `mergeSync(update)` | Apply immediately, then queue that snapshot for storage. A failed save leaves the visible edits available for retry. |
| `commit(update)` | Evaluate the updater when its queued turn begins and publish only after storage succeeds. Use for account entry, settings and reviewed AI results. Callers must block conflicting foreground edits during the write. |
| `retry()` | Queue the latest visible state again. Earlier failures do not poison the queue. |
| `flush()` | Await the currently queued tail, rejecting if that write fails. Call before navigation that requires durable edits; it does not prevent new writes. |

Only the newest queued write changes the visible saving/error status. Board revisions belong to core and callers, not the storage queue. Account snapshots use the optimistic path so edits arriving while a sync write is pending remain newer in memory. The [client services](../services/README.md#accounts-and-sync) own network synchronization and asset verification.

`storage.ts` uses SQLite for the native library and speech index, plus document files for JPEG photos, PNG pictures, and WAV clips. `storage.web.ts` opens IndexedDB only on the first storage operation, so importing shared tile visuals does not create a database. It caches blob URLs for playback/rendering; pruning or replacing an asset revokes its old URL. Media must be saved before publishing a board reference.

Omit the key set from `loadSpeechAssets` for a full playback restore, or pass a set to read only the required speech mappings. An empty set reads nothing. Native lookups use bounded SQLite parameters. Browser restores use a single cursor transaction for the full index and bounded requests for selected keys. Browser pruning revokes cached URLs after the store transaction commits.

Pruning runs when the library loads (before transient drafts and undo history exist) and when switching accounts on a shared device (`pruneAssets`, `prunePictures`, and `pruneSpeech`). An account switch persists a pending reset until the prior media has been pruned. A failed reset is retried at sign-in before the new account can use the library. Retained assets on startup include saved boards and the saved creation workspace including both boards in a pending suggestion. Do not prune during editing without also retaining transient and undo references. Creation drafts remain device-local and are excluded from account snapshots. Deleting browser storage or uninstalling without a complete backup loses local data.
