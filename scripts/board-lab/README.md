# Little Lab

## Experiment runner

Use [runExperiment](runner.ts) with a validated [RunSpec](contracts.ts), a provider environment and a local store. Picture and speech runs can use a fixed draft without calling the board provider. Each run has its own media under ignored artifacts/board-lab/. Use the offline environment for tests. Live runs can incur charges.

The pictures stage accepts a panel of reviewed candidates for each fixed tile through `candidateSets`. A matching run records the choices and artwork without generating images, searching the catalog or reusing a previous run. Provider failures can include the HTTP status. Raw response bodies stay out of snapshots.

Forced images keep their provenance through speech and partial runs. Resolving them again applies the normal picture policy. A matching-only snapshot retains its candidate sets on replay.

Run npm test -- scripts/board-lab/runner.test.ts for network-free provider, media, cancellation and snapshot checks.
