# Blob-Pages Firefox release setup

A protected stable `vX.Y.Z` tag on `main` builds the Windows release and extension ZIPs. GitHub publishes those verified assets first; it does not wait for Mozilla or require a signed XPI. The Firefox store job then submits the exact Firefox ZIP for listed distribution. Development tags do not contact Mozilla. A failed store job does not roll back the GitHub release; rerun failed jobs after correcting the cause.

## One-time setup (Firefox store submission is off by default)

1. Use the existing `blob-pages@blobui` add-on in the [Mozilla Developer Hub](https://addons.mozilla.org/developers/). Complete the first public listing manually, including its license, categories, privacy and desktop-host instructions. Check both listed and unlisted versions before choosing the first public version. A version can only be used once across those channels; don't sign a store-bound build as unlisted.
2. Protect GitHub's `v*` release tags: restrict who can create them and block updates and deletion. Keep production workflow changes on reviewed `main` commits.
3. Create a GitHub Actions environment named `amo-publishing`. Allow deployment only from the `v*` tag pattern, not branches. Use required reviewers if you want a manual approval at each submission; for unattended submission, keep the tag restrictions and omit required reviewers.
4. Create fresh [AMO API credentials](https://addons.mozilla.org/developers/addon/api/key/) as an author of the add-on. Put them **only** in the `amo-publishing` environment as `AMO_API_KEY` and `AMO_API_SECRET` (not repository-wide secrets). Replace any previously shared credential; never put the values in chat, commits, or logs.
5. Set the repository Actions variable `BLOB_PAGES_FIREFOX_PUBLISH` to `true` only when the listing and environment are ready and you want to enable automatic submissions. Use a new protected release tag. Remove the variable or set it to `false` to stop future automatic submissions.

The store job independently checks the exact tag and its ancestry on `main`, verifies the same-run artifact's SHA-256, extension version and Gecko ID, and skips an already-listed version. Update `browser-extension/version.json` when you intend to ship an extension change. A version found on the unlisted channel stops submission; it does not affect the GitHub release. Success means Mozilla accepted a submission, not that it is already public.

## Optional standalone (unlisted) XPI

The legacy `firefox-signing.yml` workflow is still manually dispatchable for a separate, deliberately unlisted version, using its own `amo-signing` environment and a stable tag's Windows build artifacts. Restrict that environment to trusted release tags and keep approval enabled if it is used. It returns an XPI workflow artifact; it no longer updates or gates the GitHub release. Never run it on a version reserved for the Firefox store. The existing signed 1.1.5 XPI is unaffected.

## Offline validation

Run `node --test settings-app/tests/amo-signing.test.cjs`. Tests use simulated AMO responses and never submit a real package.
