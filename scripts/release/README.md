# Release integration

The protected [Release workflow](../../.github/workflows/release.yml) invokes the shared Expo release toolkit. [release.config.json](../../release.config.json) owns application identities, source boundaries, destinations, profiles, and version floors. The package and reusable workflow must reference the same reviewed full toolkit SHA; use the toolkit's `scripts/sync-engine.mjs` pin updater to update both references and regenerate locks without copying implementation snapshots.

`hooks.mjs` owns only application-specific behavior: `identity` hashes tracked inputs while excluding tests, Markdown, other-platform files, and allocated versions; `stamp` mirrors allocated versions into declared metadata; `applicationHook` dispatches inspection, stamping, script type validation, and isolated server health/version checks. Lifecycle, providers, approval, persistence, and uncertain-outcome handling belong to the shared toolkit.

Beta and public-store releases use the shared `https://littlesay.app` backend. The toolkit checks Terraform and applies reviewed changes before running migrations, verifying immutable API and worker revisions, and publishing revision-pinned Firebase Hosting. [GCP operations](../../deploy/gcp/README.md#release-protection) describes the environments, approvals, and credentials.

## Preview and execution

Install with `npm ci`, then use the read-only CLI:

```sh
npm run release -- validate
npm run release -- plan --profile beta
```

## Development and manual release

Every push to protected `master` runs [Development](../../.github/workflows/development.yml). Android and iOS prepare concurrently against the existing backend, reusing compatible clients and skipping unchanged inputs. Shared package changes affect both mobile platforms and the server. Prompt resources affect only the server.

Install the Dev client linked in the workflow summary when a native build was needed. Open the summary's development-update QR code, or refresh Updates in the client and select the published update, to test the exact source commit shown. Native compatibility still uses fingerprint runtimes: an old client cannot run a bundle requiring new native inputs.

Dispatch **Release** from `master`. The dispatch authorizes both profiles. Only Terraform changes require a separate GitHub review.

- **Beta** uses the dispatch commit and requires successful push preparation for both platforms there. Later merges leave the queued release and its retries pinned. Manual previews cannot qualify.
- **Production** takes a completed beta's numeric `beta_run_id` and builds from its tested source using production channels and fresh reservations. Changes to live server or infrastructure inputs require a fresh beta or an override.
- For an override, leave the run ID empty and provide `override_reason`. Production then requires successful Dev preparation at the dispatch commit.
- Use `rebuild` to force compatible native builds. Check the summary for both commit identities and the originating beta or reason.

Manual release runs are serialized. Within a run, selected server builds, native builds and OTA exports proceed concurrently after version reservation. Store submission and OTA publication wait for any required server deployment to succeed; the [shared workflow contract](https://github.com/darkmachines-net/expo-release-template/blob/main/.github/workflows/README.md#immutable-evidence-and-job-retries) owns ordering and artifact reuse. Manual dispatch authorizes delivery to the shared backend. Development success does not advance beta/production release baselines or consume release versions.

The hosted workflow installs the official EAS CLI version pinned by [eas.json](../../apps/mobile/eas.json). Android and iOS use EAS cloud builds, one mobile semantic version, independent managed build counters, and the existing application/project identities. Both profiles build store-distributable binaries and submit selected native releases through EAS. The toolkit selects required backend, native and OTA operations; a production deployment is a full coordinated release, not an OTA-only command. Backend deployment must succeed before mobile delivery.

`beta` delivers an Android AAB to Play's **internal testing** track with release status **completed**, and an iOS store-signed build to **TestFlight** for Apple ID `6826487372`. It uses the `beta` OTA channel, EAS `preview` environment and reviewer-free GitHub `internal` credentials environment after dispatch. `production` uses its own OTA channel, a Play production-track draft and the App Store Connect destination. Store review and public rollout remain store operations. OTA-only releases publish updates without resubmitting binaries.

| Source change or request | Mobile version and delivery |
| --- | --- |
| Native fingerprint change | New major runtime and builds for every enabled platform |
| Compatible rebuild | New minor, compatible binaries, and same-runtime OTA |
| JavaScript/assets change | Patch OTA within the current major runtime |

Expo runtime is the explicit mobile major. Binaries sharing that major remain eligible; distinct older runtimes receive no automatic backports. [fingerprint.config.js](../../apps/mobile/fingerprint.config.js) retains strict native compatibility checks while excluding allocated version fields. Server inputs use a separate patch version and successful-deployment baseline.

Versions are stamped into a tagged child build commit; default-branch files are not bumped. Failed reservations consume their numbers. Source checks, Docker production builds, and OTA export have no publishing credentials. Selected server deployment must succeed before native delivery and OTA publication; the [GCP module](../../deploy/gcp/README.md) owns infrastructure and operational configuration.

## Provider setup and runtime transition

Preserve the configured application/project IDs and signing/submission credentials. Use the beta and production OTA channels for release builds. Restrict the `internal` GitHub environment to `master` and keep it reviewer-free for automatic Dev preparation. Keep `production` restricted to `master` without reviewers. See [GCP release protection](../../deploy/gcp/README.md#release-protection) for deployment identities. Their EAS environments are `preview` and `production`.

Keep the Expo owner and slug in [app.json](../../apps/mobile/app.json) aligned with `mobile.owner` and `mobile.slug` in the release configuration. The Release and Development workflows use the repository's `EXPO_TOKEN`, which must have access to the Expo account that owns the project. The Google iOS callback schemes are readable project-level EAS variables in `preview` and `production`. Declare readable release inputs in `mobile.publicVariables`.

Ordinary EAS builds use managed signing credentials. Configure store signing/provisioning and assign the app's Google Play service-account key and App Store Connect team API key in EAS before running noninteractive submission. [iOS profile repair](https://github.com/darkmachines-net/expo-release-template/blob/main/src/README.md#ios-store-signing) uses EAS's built-in credential setup and requires provisioning access. Build-signing and store-submission credentials are separate. The shared workflow's Android signing secret names, where required, are `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`.

Manage tester membership in the stores: Play internal testers must join the configured tester list and opt in. In App Store Connect, create a TestFlight internal group with [automatic distribution](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/) and invite the intended team members. The toolkit uploads builds but does not create groups or invite testers. Testers outside the App Store Connect team require an [external group and TestFlight review](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/); submission success alone does not establish tester availability. Complete any store-required processing. [app.config.js](../../apps/mobile/app.config.js) owns the iOS export-compliance declaration and its encryption assumptions; new binaries embed the answer to avoid repeated TestFlight compliance prompts. Already uploaded builds still require their existing compliance answer, and OTA updates cannot change it.

Before the first release under the major-runtime policy, verify EAS-managed Android `versionCode` and iOS `buildNumber` meet the configured floors. Retain higher provider/store counters; missing or lower counters block preflight. The semantic and build-number floors live in `release.config.json`. Counter setup does not build or submit an application. Preserve both profiles' iOS submission targets in `apps/mobile/eas.json`. Build distribution is part of the native fingerprint: switching from direct-install to store binaries establishes a new major runtime and requires fresh native builds.

Existing plans, receipts, pending requests, and old runtime baselines are not imported. Existing installations need a new native binary before receiving OTA updates under this policy. Before dispatch, verify the repository has Actions write access to the configured GHCR image and the deployer pulls that image; a repository transfer does not authorize changing the image destination. A human performs the first release and verifies real native installation, store handoff where applicable, and server health.

## iOS build review

1. Confirm the EAS project, App Store Connect access, signing and [provider configuration and store review](../../deploy/gcp/README.md#store-review). Check [Apple’s current upload minimum](https://developer.apple.com/news/upcoming-requirements/) (Xcode 26 and iOS 26 SDK or later) separately from [Expo SDK 58](https://docs.expo.dev/versions/v58.0.0/) (Xcode 26.4+, iOS 16.4+). Development uses registered devices and ad hoc signing. TestFlight requires a store build.
2. Identify the exact EAS build from the workflow, including profile, source, version and independent iOS build number. Record its checksum. On macOS verify the extracted app with `codesign --verify --deep --strict`, then read signed entitlements with `codesign` and decode the embedded profile with `security cms`. Keep profiles, certificates and device identifiers private.
3. [inspectIosMetadata](ios-metadata.mjs) accepts decoded records only. Pass `info` (Info.plist), `updates` (Expo.plist), `entitlements`, `provisioning` and `privacy` (app PrivacyInfo.xcprivacy) together, then the expected `profile`, `version`, `buildNumber` and public `googleScheme` from independent build inputs. See the [examples and mismatch tests](ios-metadata.test.mjs). For provisioning, pass only Entitlements, ExpirationDate, ProvisionsAllDevices and, when present, a redacted ProvisionedDevices array. Review the fingerprint file for Development and the major runtime and channel for store builds. Check every embedded SDK privacy manifest and required-reason API against actual use. Verify the [encryption declaration](../../apps/mobile/app.config.js) separately.
4. After an authorized beta dispatch, verify App Store Connect processing, export compliance, group assignment and installation from TestFlight. On iPhone and iPad check Google and email entry, cancellation, relaunch, deletion, offline restore, photo permission denial, rotation and generated audio. Replay a finished word, queue several different cards and check that only the last follows. Interrupt playback, change language and reopen the board. Compare the audible sequence with playing and pending indicators.

## Fresh releases after failure and validation

For transient provider or infrastructure failures, use **Re-run failed jobs**. The shared toolkit retains the original plan and versions, restores completed artifacts, reconnects to accepted EAS builds and skips confirmed submissions or other provider operations. Android and iOS successes are recorded independently. A lost acknowledgement without a durable receipt can still cause redundant delivery on an explicit retry. A fresh dispatch also remains available without cleaning deployment records; prior reservations remain consumed. See [toolkit workflow operations](https://github.com/darkmachines-net/expo-release-template/blob/main/.github/workflows/README.md#immutable-evidence-and-job-retries) for the retry contract. Source, configuration or toolkit fixes require a new Release run from the fixed commit; retrying an existing run preserves its original build commit and toolkit pin.

The server image smoke test uses `NODE_ENV=test`, disposable PostgreSQL and demo Firebase configuration. It applies migrations, checks `/api/ready`, then verifies the server health/version without running an Auth emulator or provisioning a development login. `server-smoke.test.ts` exercises auth initialization with this configured environment; [service tests](../../tests/README.md#service-tests) cover real emulator-backed authentication. Local development retains its [automatic test login](../../apps/server/src/accounts/README.md#session-and-api-boundaries).

Use EAS/store tooling for store review and later promotions. The integration has no candidate/version PRs, local release wrappers, retained-artifact commands, history imports, or replay CLI. Do not add consumer lifecycle or recovery implementations.

## Development previews

Run **Development → build** from master to build a separate Little Say Dev phone app and publish its matching hosted JavaScript preview after configuring EAS signing. The workflow summary provides both links: install the client, then open its preview by scanning the development-build QR code or refreshing the client's Updates tab and selecting the named branch. No Metro server or second update dispatch is needed. Publication requires the finished client's runtime to match the exported bundle; a failed export, build or publication leaves the workflow incomplete. Retry failed jobs to reuse completed outputs.

The development application ID is net.darkmachines.littlesay.development. Android uses an APK; iOS uses registered-device ad hoc distribution. Dev clients can open any fingerprint-compatible preview, including the Release workflow's `development` channel. Manual **Development** runs publish isolated preview branches. Keep **Use workflow from** set to master; to include pending changes, set **Source** to their pushed branch name (for example, codex/android-tile-audio) or full commit SHA. A blank Source builds the master dispatch commit. **Development → update** publishes another preview for an existing compatible client. If the client says “No compatible update found,” older branches may target different native inputs; publish from the client's source commit or run build to produce a new matched pair.

With that app installed, run `npm run preview -- --platform android` (or ios) from your working copy before review. Uncommitted edits are included. Open the printed EAS dashboard link and scan its development-build preview QR code. Native changes require another development build; JavaScript-only changes reuse it. For Metro live reload and concurrent worktrees, follow the [development launcher](../README.md#development-launcher), which uses the toolkit's public native-launch preparation interface. The [shared development contract](https://github.com/darkmachines-net/expo-release-template/blob/main/src/consumer/README.md#development-previews) owns native setup and compatibility. Hosted previews require EAS CLI 25.3.0 and EAS login locally.

Beta follows channel beta and submits to Play internal testing and TestFlight. Production follows channel production and creates a Play production draft; App Store review/public release remains a provider operation. Store processing and tester-group availability must be checked separately. Beta delivery and Dev preparation use the existing `internal` credentials environment.
