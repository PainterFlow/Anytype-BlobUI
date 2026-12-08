# Mozilla unlisted signing setup

The Windows release flow is split into trusted phases:

1. `windows-release.yml` builds and validates the Windows, Chromium, and unsigned Firefox artifacts on a protected release tag, then dispatches `firefox-signing.yml`.
2. `firefox-signing.yml` signs or resumes the unlisted Mozilla version. If review is pending, it automatically dispatches bounded continuations for up to 24 hours total.
3. Only after a signed XPI and SHA-256 handoff are confirmed does it dispatch `windows-release-publish.yml`. Validation failure or expiry publishes nothing.

The unsigned Firefox ZIP and all Chromium assets remain unchanged; the signed Firefox/Zen asset is `blob-pages-firefox.xpi`.

## One-time owner setup

Do this once in the GitHub and Mozilla web interfaces. Do not put credential values in the repository.

1. Protect release tags with GitHub rulesets. Cover `refs/tags/v*` and `refs/tags/dev-*`, restrict creation to the release owner/maintainers, and block updates, deletion, and non-fast-forward replacement. Release automation assumes tags cannot be moved after their workflow starts.
2. In GitHub **Settings > Environments**, create `amo-signing` for `PainterFlow/Anytype-BlobUI`.
3. Restrict deployment to selected tag patterns `v*` and `dev-*`.
4. Require at least one owner/maintainer reviewer for `amo-signing`. GitHub applies environment approval to each signing job/run, so continuation runs can wait for approval; the 24 hour deadline continues while they wait. If fully unattended continuation is chosen instead, keep the tag restrictions and understand that any validated protected release tag can use the AMO secrets without a separate approval.
5. Sign in to the Mozilla Add-ons Developer Hub with the account that owns `blob-pages@blobui`, open the [API credentials page](https://addons.mozilla.org/en-US/developers/addon/api/key/), and create JWT credentials.
6. Add those values as `amo-signing` environment secrets named exactly:
   - `AMO_API_KEY`
   - `AMO_API_SECRET`
7. Keep the values out of files, issues, pull requests, logs, and local tests. The workflows reference them only as GitHub Actions secrets.
8. The dispatchable workflows must exist on the repository default branch before the first automated signing release. After merging this CI change, use a future tag; do not reuse or move an old tag.

## Signing and publish validation

Before AMO secrets are used, each signing attempt checks:

- the workflow is running on the exact `vX.Y.Z` or `dev-X.Y.Z` tag;
- the tag, dispatch input, and workflow event all resolve to the same commit;
- that commit is an ancestor of `origin/main` for stable tags or `origin/dev` for dev tags;
- the original Windows build run ID, unsigned Firefox ZIP SHA-256 handoff, timestamp, and bounded attempt counter.

Each attempt downloads the original build artifact by run ID, verifies the unsigned ZIP hash, and calls the Mozilla signing API with `channel=unlisted`. It resumes an existing AMO version instead of uploading duplicates. A successful download is accepted only after the AMO SHA-256, signed XPI hash, signature entries, extension contents, version, and Gecko ID validate.

Publishing separately verifies the exact tag and branch ancestry, the successful build/signing workflow run IDs and workflow paths, all ZIP/XPI hashes, and the Mozilla signing report before creating or updating the GitHub release.

## Bounded 24 hour continuation

GitHub's current official Actions limits are 6 hours per GitHub-hosted job and 35 days per workflow run. This flow does not run a 24 hour job: each signing job polls at most 4 hours and has a 255 minute job timeout. At most 6 attempts are used, and all attempts share the original `signing_started_at` deadline, so the total window is capped at 24 hours even with queue or approval delays.

If validation or review fails, if six attempts are exhausted, or if the deadline expires, no publish workflow is dispatched. The signing run summary says why. If Mozilla completes while an attempt is pending, the next continuation resumes the same unlisted version and can finish quickly.

Bump `browser-extension/version.json` whenever the Firefox package contents change. AMO versions cannot be reused after deletion, and a content mismatch correctly blocks the release.

## Local validation

Use the dry run to validate a locally built unsigned package without credentials or network access:

```powershell
node browser-extension/sign-amo.mjs --input dist/blob-pages-firefox.zip --output .test-run/amo-dry-run/blob-pages-firefox.xpi --report-prefix .test-run/amo-dry-run/blob-pages-firefox-signing --dry-run
```

Never put real Mozilla credentials in local commands, files, or tests.
