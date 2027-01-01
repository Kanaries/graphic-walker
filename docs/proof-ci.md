# Proof CI for maintainers

Contributors can open a PR as usual. Forks and pushes to `main` use all three
hosted checks. A newer push replaces the previous Auto Build run for the same
PR or for `main`. Release workflows are independent.

For same-repository PRs, [Auto Build](../.github/workflows/auto-build.yml) verifies
each signed result against the base branch's [policy](../.proof-ci.json).
Missing or invalid results leave the corresponding hosted checks enabled.
A changed base, a different merge tree, an expired result (24 hours), or edits
to the policy, workflows or local actions require hosted checks.

## Enroll a trusted clone

Use [Proof CI v0.3.0](https://github.com/ObservedObserver/proof-ci/tree/v0.3.0)
with Node 22.20.0 and Corepack. The commit hook runs project code in every
linked worktree. Keep untrusted changes in a separate clone without signing
keys. To start with the Node 22 build, run from the repository root.

```sh
git fetch origin main
proof-ci install build22
```

If enrollment is needed, submit the printed public key and environment for
review under each requested check. Keep the private key outside the repository.
After approval, fetch and repeat installation. Repeat after a policy change.

| Check | Local work |
| --- | --- |
| `build22` | Build the library, DuckDB and Playground on Node 22 |
| `build20` | Build on Node 20 and run the packed Vite consumer smoke test |
| `e2e` | Run the full Chromium, Firefox and WebKit suite on Node 22 |

To sign all three, set `NODE20_BIN` to the Node 20 bin directory in the environment
that invokes Git, install the Playwright browsers, and run
`proof-ci install build22 build20 e2e`. The [local checks](../.github/actions/proof-ci/check.sh)
use Yarn Classic in temporary copies so generated schemas stay out of the checkout.

Start from the latest `origin/main`, stage all intended changes and commit normally.
The hook adds signed trailers to the commit. Run `proof-ci status` to check the
current commit. A failed local command stops the commit. Use `proof-ci uninstall`
to return this clone to hosted checks.
