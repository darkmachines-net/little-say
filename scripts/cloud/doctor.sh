#!/usr/bin/env bash
# Report checkout, tool, virtual audio and pinned browser readiness without installing anything.
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$cloud_root"
failed=0
fail() {
  echo "FAIL: $*" >&2
  failed=1
}
echo "Checkout $(git rev-parse HEAD), $(uname -sm), Debian $(cat /etc/debian_version)"
echo "Node $(node -v), npm $(npm -v)"
[[ $(node -v) == v24.22.3 ]] || fail "Select Node 24.22.3 in Cloud settings."
for dir in "${cloud_caches[@]}"; do
  [[ -d $dir && -w $dir ]] || fail "Missing or unwritable cache: $dir"
done
[[ -x node_modules/.bin/tsx && $(cat node_modules/.little-say-cloud 2>/dev/null) == "$(cloud_fingerprint)" ]] ||
  fail "Dependencies are stale. Run scripts/cloud/setup.sh."
[[ $(cat "$cloud_tools/revision" 2>/dev/null) == "$(cloud_tools_key)" ]] ||
  fail "Cloud tools are stale. Run scripts/cloud/setup.sh."
java -version || fail "JDK runtime unavailable."
javac -version | grep '^javac 17\.' || fail "Run setup to install JDK 17."
docker info --format 'Docker {{.ServerVersion}} {{.SecurityOptions}}' | grep rootless ||
  fail "Enable rootless Docker at $DOCKER_HOST."
docker compose version && docker compose -f compose.yaml -f scripts/cloud/compose.yaml config -q ||
  fail "Check Docker Compose and the cloud override."
pulseaudio --version && pactl get-default-sink | grep -x little_say_test_audio ||
  fail "Run setup to start this task's PulseAudio sink."
node_modules/.bin/playwright --version || fail "Playwright CLI unavailable."
node --input-type=module <<'JS' || fail "Run setup with Playwright download access and check the browser libraries above."
import { chromium, firefox } from 'playwright';
for (const browser of [chromium, firefox]) {
  try {
    const instance = await browser.launch();
    console.log(browser.name(), instance.version(), browser.executablePath());
    await instance.close();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
JS
exit "$failed"
