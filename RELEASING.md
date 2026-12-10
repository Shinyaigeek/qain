# Releasing qain

Maintainer notes. Cutting a GitHub Release runs
[`.github/workflows/release.yml`](./.github/workflows/release.yml), which
verifies the tag, builds, runs the full test suite, and **stages** every
`@qain/*` package with
[npm staged publishing](https://docs.npmjs.com/staged-publishing). A staged
version is not installable. It goes live only when a maintainer approves it on
npmjs.com with 2FA, so CI alone can never ship a release.

There is **no `NPM_TOKEN`**. The workflow authenticates to npm with
[trusted publishing](https://docs.npmjs.com/trusted-publishers/): GitHub mints
a short-lived OIDC token for the job, npm verifies it came from this repo and
this workflow file, and grants publish rights for that request only. Nothing
long-lived is stored anywhere, so there is no token to leak, rotate, or scope.

## Cutting a release

1. Bump `version` in all five `packages/*/package.json` to the same value, and
   update `CHANGELOG.md`. Merge that to `main`.
2. Create a GitHub Release tagged `v<version>` (the tag must match the
   `package.json` versions exactly — the workflow hard-fails otherwise, because
   a mismatched tag publishes the wrong version under the right name and npm
   has no undo).
3. Staging starts on `release: published`. Watch the run.
4. On npmjs.com, open **Staged Packages**, check each version (file list,
   size, provenance), and **Approve** all five in one batch with 2FA. Approval
   waits while npm's malware scan runs. `npm stage list` and
   `npm stage approve <stage-id>` do the same from a terminal.

The job packs with `pnpm pack`, which rewrites `workspace:*` to real versions,
and stages the tarballs with `npm stage publish`. It skips versions already on
the registry, so a re-run after a partial failure stages only what is missing.

## One-time npmjs.com setup

Trusted publishing is configured **per package**, on npm's side. All five
packages need it: `@qain/core`, `@qain/cli`, `@qain/playwright`,
`@qain/vitest`, `@qain/storybook`. Miss one and that package alone fails the
publish with a `404`.

For each package, go to
`https://www.npmjs.com/package/<name>/access` → **Trusted Publisher** →
*GitHub Actions*, and enter:

| Field | Value |
| --- | --- |
| Organization or user | `Shinyaigeek` |
| Repository | `qain` |
| Workflow filename | `release.yml` |
| Environment | *(leave empty)* |
| Allowed actions | `npm stage publish` only (the default since 2026-09-03) |

The workflow filename is matched exactly, including the `.yml` extension —
renaming or moving the workflow breaks publishing until the config is updated
to match. A package can hold several trusted publisher configurations, and a
token that matches any one of them is accepted.

A new configuration expires if it has not authorized a successful publish or
stage within 2 days of being created.

npm CLI 11.10+ also ships `npm trust`, which sets the same configuration for
several packages in one command instead of five trips through the UI. The web
UI is the reference path; treat the command as a convenience.

### Then remove token access

[`beta.yml`](./.github/workflows/beta.yml) still publishes with `NPM_TOKEN`.
Move it to trusted publishing first, with its own configuration per package
and `beta.yml` as the workflow filename, or it stops working at step 2 below.

Once a release has published successfully over OIDC:

1. Per package, on the same **Access** page, set *Publishing access* to
   **Require two-factor authentication and disallow tokens**. This blocks
   classic and granular tokens; OIDC keeps working, since it is not a token
   grant.
2. Delete the repository secret: GitHub → *Settings* → *Secrets and variables*
   → *Actions* → remove `NPM_TOKEN`.
3. Revoke the token itself on npm → *Access Tokens*, so it is dead even if a
   copy survives somewhere.

Do these **after** a green OIDC publish, not before. Until then the token is
the rollback path.

## Requirements this depends on

- **`id-token: write`** on the publish job. Without it GitHub mints no OIDC
  token and the publish falls back to unauthenticated.
- **npm >= 11.15** for `npm stage`. The job uses the npm bundled with the Node
  in `.nvmrc`.
- **pnpm >= 11.1.3.** Earlier pnpm 11 builds forwarded the unexpanded
  `${NODE_AUTH_TOKEN}` placeholder that `actions/setup-node` writes into
  `.npmrc` as a literal bearer token; the registry rejected it with a `404`
  before OIDC was tried. `packageManager` pins a newer pnpm — don't lower it.
- **A GitHub-hosted runner.** Self-hosted runners are not accepted as trusted
  publishers.
- **`repository` in each `package.json`** pointing at this repo. Provenance
  attestation is verified against it.
- **`--provenance`** stays on the publish command. npm documents provenance as
  automatic under trusted publishing, but passing it explicitly is what
  reliably produces the attestation, and it costs nothing if redundant.

## Adding a sixth package

npm cannot pre-register a trusted publisher for a package that does not exist
yet ([npm/cli#8544](https://github.com/npm/cli/issues/8544)), so a brand-new
`@qain/*` package has a chicken-and-egg problem: publish `0.0.1` once manually
from a laptop (`npm publish --access public`, 2FA at the prompt), then
configure its trusted publisher as above. Every later release goes through CI
like the rest.

## When a publish fails

- **`404 Not Found` on one package** — its trusted publisher is missing or
  mismatched (wrong workflow filename, wrong repo, an environment set on one
  side only). Compare the npm config against the table above. All fields are
  case-sensitive. A direct `npm publish` or `pnpm publish` against a stage-only
  configuration fails the same way, so check the job still runs
  `npm stage publish`.
- **`404` on every package** — the OIDC token was never minted or never used.
  Check `id-token: write` is still on the job and that the pnpm version did not
  get lowered.
- **Publish succeeded but no provenance badge** — the run lost `id-token:
  write`, or `--provenance` was dropped from the publish step.
- **Need to ship right now** — re-add `NPM_TOKEN` as a repository secret,
  replace the stage step with `pnpm publish -r --provenance --no-git-checks`,
  and give it `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` in `env`. That skips
  the approval step. It only works if *Publishing access* has not yet been set
  to disallow tokens.
