#!/usr/bin/env bash
# Runs the CLI for the GitHub Action: expands the file globs, writes the job summary, maps exit codes to fail-on.
set -u
shopt -s nullglob
shopt -s globstar 2>/dev/null || true

case "${PREFLIGHT_FAIL_ON:-fail}" in
  fail | none) ;;
  *)
    echo "::error::fail-on must be fail or none, got ${PREFLIGHT_FAIL_ON}"
    exit 2
    ;;
esac

node_version="$(node --version 2>/dev/null)" || node_version=""
if ! [[ "$node_version" =~ ^v([0-9]+)\. ]] || (( BASH_REMATCH[1] < 18 )); then
  echo "::error::Node.js 18 or newer is needed (add actions/setup-node before this step)"
  exit 2
fi

files=()
while IFS= read -r raw || [ -n "$raw" ]; do
  pattern="$(printf '%s' "$raw" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  [ -n "$pattern" ] || continue
  # Newline-only IFS: the pattern expands as a glob but is never split on spaces.
  IFS=$'\n'
  set -- $pattern
  unset IFS
  if [ "$#" -eq 0 ]; then
    echo "::notice::No file matches ${pattern}"
    continue
  fi
  files+=("$@")
done <<EOF
${PREFLIGHT_FILES:-}
EOF

if [ "${#files[@]}" -eq 0 ]; then
  echo "::error::No file matches any line of the files input"
  exit 2
fi

route="${PREFLIGHT_ROUTE:-app}"
if [ "${PREFLIGHT_API:-false}" = "true" ]; then
  if [ "$route" != "app" ] && [ "$route" != "api" ]; then
    echo "::error::api is true but route is ${route}"
    exit 2
  fi
  route=api
fi

args=(--markdown --platform "${PREFLIGHT_PLATFORMS:-all}" --route "$route")
args+=(--tiktok-endpoint "${PREFLIGHT_TIKTOK_ENDPOINT:-upload}")
[ -n "${PREFLIGHT_TIKTOK_MAX_SECONDS:-}" ] && args+=(--tiktok-max-seconds "$PREFLIGHT_TIKTOK_MAX_SECONDS")
[ "${PREFLIGHT_LOUDNESS:-false}" = "true" ] && args+=(--loudness)

out="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/shortform-preflight-$$.md"
node "${GITHUB_ACTION_PATH:-$(dirname "$0")/..}/bin/shortform-preflight.mjs" "${args[@]}" -- "${files[@]}" >"$out"
code=$?

cat "$out"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then cat "$out" >>"$GITHUB_STEP_SUMMARY"; fi
rm -f "$out"
if [ -n "${GITHUB_OUTPUT:-}" ] && [ "$code" -le 1 ]; then echo "result=$code" >>"$GITHUB_OUTPUT"; fi

if [ "$code" -eq 1 ]; then
  if [ "${PREFLIGHT_FAIL_ON:-fail}" = "none" ]; then
    echo "::warning::A video failed a check, or a limit could not be read. fail-on is none, so the step passes."
    exit 0
  fi
  echo "::error::A video failed a check, or a limit could not be read. The job summary has the table."
  exit 1
fi
exit "$code"
