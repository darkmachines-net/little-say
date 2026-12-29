#!/usr/bin/env bash
# Exercise dependency invalidation and the opt-in CA build mount without touching node_modules or services.
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$cloud_root"
docker compose -f compose.yaml config --format json | node -e '
  const config = JSON.parse(require("fs").readFileSync(0));
  if (config.services.auth.build.secrets?.length) throw Error("local Auth should not require cloud secrets");
'
docker compose -f compose.yaml -f scripts/cloud/compose.yaml config --format json | node -e '
  const config = JSON.parse(require("fs").readFileSync(0));
  if (config.services.auth.build.secrets[0].source !== "cloud_ca" ||
      config.secrets.cloud_ca.file !== "/etc/ssl/certs/ca-certificates.crt") throw Error("missing build CA");
'
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
inputs=(package.json package-lock.json .npmrc apps/*/package.json packages/*/package.json scripts/cloud/*)
cp --parents "${inputs[@]}" "$fixture"
before=$(cloud_fingerprint)
cd "$fixture"
[[ $(cloud_fingerprint) == "$before" ]]
for file in package-lock.json apps/mobile/package.json scripts/cloud/setup.sh; do
  cp "$file" original
  echo >> "$file"
  [[ $(cloud_fingerprint) != "$before" ]]
  mv original "$file"
done
echo "Cloud fingerprint and Compose checks passed"
