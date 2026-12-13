#!/usr/bin/env bash
# Installs the pnpm version the root package.json's packageManager names into $RUNNER_TEMP and puts it on the
# job's PATH, for .github/actions/setup-pnpm when pnpm/action-setup failed. Tries again only when npm fails on a
# network error (EIDLETIMEOUT, ETIMEDOUT, ECONNRESET, EAI_AGAIN), up to SETUP_PNPM_TRIES times (default 2: with
# action-setup's own try, three in all); any other error fails at once (#11219).
set -uo pipefail
tries=${SETUP_PNPM_TRIES:-2}
delay=${SETUP_PNPM_DELAY:-15}
version=$(node -p 'require("./package.json").packageManager.split("@")[1]') || exit 1
prefix="${RUNNER_TEMP:?}/setup-pnpm-retry"
log=$(mktemp)
for ((try = 1; try <= tries; try++)); do
    if npm install --no-save --no-audit --no-fund --prefix "$prefix" "pnpm@$version" > "$log" 2>&1; then
        cat "$log"
        echo "$prefix/node_modules/.bin" >> "${GITHUB_PATH:?}"
        echo "pnpm $version installed (try $try)"
        exit 0
    fi
    cat "$log"
    if ! grep -qE 'EIDLETIMEOUT|ETIMEDOUT|ECONNRESET|EAI_AGAIN' "$log"; then
        echo "::error::installing pnpm $version failed, not on a network error: not retried"
        exit 1
    fi
    echo "::warning::installing pnpm $version hit a network error (try $try of $tries)"
    ((try < tries)) && sleep $((delay * try))
done
echo "::error::installing pnpm $version failed on a network error $tries times"
exit 1
