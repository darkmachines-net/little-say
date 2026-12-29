#!/usr/bin/env bash
# Refresh this checkout's dependencies and prepare cloud QA tools.
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$cloud_root"
case ${1:-} in
  ""|--no-browsers) ;;
  *) echo "Usage: $0 [--no-browsers]" >&2; exit 2 ;;
esac
[[ $(node -v) == v24.22.3 ]] || { echo "Select Node 24.22.3 in Cloud settings." >&2; exit 1; }
mkdir -p "${cloud_caches[@]}"
stamp=node_modules/.little-say-cloud
fingerprint=$(cloud_fingerprint)
if [[ ! -x node_modules/.bin/playwright || ! -x node_modules/.bin/tsx || $(cat "$stamp" 2>/dev/null) != "$fingerprint" ]]; then
  DOWNLOAD_AGENT="$cloud_root/scripts/cloud/re2-proxy.mjs" npm ci --no-audit --no-fund
  echo "$fingerprint" > "$stamp"
else
  echo 'Workspace dependencies current'
fi

tools_key=$(cloud_tools_key)
if [[ ! -x $JAVA_HOME/bin/javac || ! -x $cloud_tools/bin/pactl || ! -x $cloud_tools/bin/pulseaudio || $(cat "$cloud_tools/revision" 2>/dev/null) != "$tools_key" ]]; then
  docker build --secret id=cloud_ca,src=/etc/ssl/certs/ca-certificates.crt \
    --output "type=local,dest=$cloud_tools" scripts/cloud
  echo "$tools_key" > "$cloud_tools/revision"
fi
chmod 700 "$PULSE_RUNTIME_PATH"
if ! pactl info >/dev/null 2>&1; then
  LD_LIBRARY_PATH="$cloud_tools/modules:$LD_LIBRARY_PATH" pulseaudio --daemonize=yes --exit-idle-time=-1 --dl-search-path="$cloud_tools/modules" \
      -n -L module-native-protocol-unix
fi
if ! pactl list short sinks | grep -w little_say_test_audio; then
  pactl load-module module-null-sink sink_name=little_say_test_audio
fi
pactl set-default-sink little_say_test_audio
if [[ ${1:-} == --no-browsers ]]; then
  echo "Browser provisioning omitted by request."
else
  node_modules/.bin/playwright install chromium firefox
fi
