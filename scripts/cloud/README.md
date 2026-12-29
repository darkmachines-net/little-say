# Little Say in Codex Cloud

Use a private **Little Say · Debian 13 QA candidate** with 4 vCPUs, 16 GiB RAM,
32 GiB disk, Node 24.22.3, Git, the Debian 13 desktop libraries and managed
rootless Docker with Compose v2 and BuildKit. Mount only
`darkmachines-net/little-say` at `/workspace/little-say` with checkout refresh.
Select the branch containing these scripts during review. Keep the package
managers preset (including GitHub for the pinned release toolkit, Docker Hub,
Debian, npm and HashiCorp). Allow HTTPS to `cdn.playwright.dev`,
`playwright.download.prss.microsoft.com` and `storage.googleapis.com` for Playwright
and Chrome for Testing redirects during preparation. Check the locked CLI's
`node_modules/.bin/playwright install --dry-run chromium firefox` when upgrading.
Preserve platform proxies and CA trust. No inbound ports, production secrets,
Android SDK or real accounts are required for this test workflow.

## Install script

```bash
cd /workspace/little-say && scripts/cloud/setup.sh
```

## Start skill and every refreshed task

Run this block in Bash before working, including after a branch refresh. Cloud
does not rerun install or startup on background checkout refresh. Source
`scripts/cloud/env.sh` again in **each new shell** before running npm commands.

```bash
cd /workspace/little-say && source scripts/cloud/env.sh &&
  scripts/cloud/setup.sh && scripts/cloud/doctor.sh
```

Setup reuses `/workspace/.cache/little-say/{npm,xdg,expo,gradle,qa,ms-playwright}`
outside the checkout. Use the same task user for install and runtime. The
shell-only Expo home override isolates CLI settings here. Never sign in to
Expo in this test environment. Docker keeps its normal credential paths.
A marker under `node_modules` records the lock, workspace manifests, npm
configuration, Node, npm, platform, architecture and provisioning inputs.
Changing these or losing the tools triggers a clean install. The locked
Playwright installer checks browser revisions on each run. A separate Docker
build exports Temurin JDK 17 and Debian audio and Firefox dependencies to the
user cache. The task starts a dedicated PulseAudio server with the
`little_say_test_audio` null sink. The Auth emulator keeps its own Java 21.
The cloud Compose override mounts the system trust bundle as a build secret
only for Auth. The normal local Compose invocation remains unchanged.

If downloads are blocked, `scripts/cloud/setup.sh --no-browsers` prepares the
other checks. Doctor still reports missing browsers. Restore approved access,
rerun full setup and doctor, then run the browser tests before claiming QA.

## Verification

Use `scripts/cloud/test.sh` for the fingerprint and Compose regression checks.
Run heavy stages sequentially. Keep the checkout free of production environment
files and keys. The existing test runners create disposable Compose projects
with PostgreSQL 17, Firebase Auth and synthetic providers. They own teardown.
Leave persistent development volumes alone.

```bash
npm run check
npm run test:services
npm run test:web -- tests/web/speech.spec.ts
npm run test:web -- tests/web/safe-area.spec.ts
npm run test:web -- tests/web/editor-transition.spec.ts
npm run test:web -- tests/web/settings.spec.ts
npm run test:accounts:web
npm run test:web -- tests/web/conversation.spec.ts tests/web/creation-drafts.spec.ts
```

Check both Chromium and Firefox speech results, including actual Firefox Web
Audio playback. Doctor only checks launches. Review `artifacts/screenshots`
and failure traces under `artifacts/tests`. Follow [CI](../../.github/workflows/ci.yml)
for Terraform validation and mocked tests. To check native entry resolution
without native builds, run the following for each platform and inspect the
source maps for `Entry.tsx` and the absence of `Entry.web.tsx`.

```bash
for platform in android ios; do
  npm exec -w @little-say/app -- expo export --platform "$platform" \
    --output-dir "../../artifacts/$platform" --source-maps || break
done
```
