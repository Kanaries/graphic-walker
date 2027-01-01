#!/usr/bin/env bash
set -euo pipefail

# The playground build writes tracked schemas. Keep those and all generated
# bundles out of the developer's checkout, including in linked worktrees.
work=$(mktemp -d "${TMPDIR:-/tmp}/gw-proof-ci.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
git ls-files -z --cached --others --exclude-standard | tar -cf - --null -T - | tar -xf - -C "$work"
cd "$work"
export CI=true

if [[ $1 == build20 ]]; then
    export PATH="${NODE20_BIN:?Set NODE20_BIN to the Node 20 bin directory}:$PATH"
    node -e 'if (process.versions.node.split(".")[0] !== "20") process.exit(1)'
fi

# Keep large Vite data URLs out of the commit hook output.
run_yarn() {
    echo "Proof CI: yarn $*"
    corepack yarn@1.22.22 "$@" >"$work/yarn.log" 2>&1 || {
        tail -c 8192 "$work/yarn.log" >&2
        exit 1
    }
}

run_yarn install --frozen-lockfile
case "$1" in
    build22|build20)
        # playground builds the library and DuckDB before building the app.
        run_yarn workspace playground build
        if [[ $1 == build20 ]]; then
            run_yarn test:consumer
        fi
        ;;
    e2e)
        run_yarn workspace @kanaries/graphic-walker test:e2e
        ;;
    *) exit 1 ;;
esac
