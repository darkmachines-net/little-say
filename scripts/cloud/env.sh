# Shared task environment. Source in Bash so later npm commands inherit these paths.
cloud_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# Keep writes in the mounted workspace without moving HOME or Docker credentials.
cloud_cache=$(dirname "$cloud_root")/.cache/little-say
export XDG_CACHE_HOME=$cloud_cache/xdg
export npm_config_cache=$cloud_cache/npm
export GRADLE_USER_HOME=$cloud_cache/gradle
export PLAYWRIGHT_BROWSERS_PATH=$cloud_cache/ms-playwright
export EXPO_NO_TELEMETRY=1
export __UNSAFE_EXPO_HOME_DIRECTORY=$cloud_cache/expo
cloud_caches=("$XDG_CACHE_HOME" "$npm_config_cache" "$__UNSAFE_EXPO_HOME_DIRECTORY" "$GRADLE_USER_HOME" "$PLAYWRIGHT_BROWSERS_PATH" "$cloud_cache")

cloud_fingerprint() {
  {
    node -p 'JSON.stringify([process.version,process.platform,process.arch])'
    npm --version
    sha256sum /etc/os-release package-lock.json package.json apps/*/package.json packages/*/package.json .npmrc scripts/cloud/{env.sh,re2-proxy.mjs,setup.sh}
  } | sha256sum | cut -d' ' -f1
}
export LITTLE_SAY_CLOUD=1

# Pin the task to the managed rootless endpoint, even with a saved Docker context.
unset DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH
export DOCKER_HOST=unix:///var/run/docker.sock
cloud_tools=$cloud_cache/qa
export JAVA_HOME=$cloud_tools/jdk
export PATH="$JAVA_HOME/bin:$cloud_tools/bin:$PATH"
export PULSE_RUNTIME_PATH=$cloud_cache/pulse
export PULSE_STATE_PATH=$PULSE_RUNTIME_PATH
export PULSE_COOKIE=$PULSE_RUNTIME_PATH/cookie
export PULSE_SERVER=unix:$PULSE_RUNTIME_PATH/native
cloud_caches+=("$PULSE_RUNTIME_PATH")

cloud_tools_key() {
  { uname -m; sha256sum scripts/cloud/Dockerfile /etc/os-release; } | sha256sum | cut -d' ' -f1
}
export LD_LIBRARY_PATH="$cloud_tools/lib:$cloud_tools/lib/pulseaudio${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
