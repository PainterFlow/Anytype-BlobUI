# Web Embeds

Open Integrations, then Web Embeds. Each provider has its own Enabled switch. The gear opens options for that provider. Save applies edits and Undo restores the previous settings. The wrench beside Web Embeds opens the [website author guide](../settings-app/ui/screens/web-embeds-guide.md).

BlobUI saves the provider list in `Settings/web-embeds.json`. It also reads older files that wrap the list in a `providers` property. The local `cache/web-embeds.json` includes bookmark URLs, metadata and images. Treat this file as private.

## What goes over the network

An enabled Anytype API v2 key lets BlobUI read spaces, types and bookmark search results. The key stays with the configured Anytype connection. Built-in providers use public requests and can refresh previously discovered URLs without a key. BlobUI cannot discover new URLs from CSS alone.

Custom Websites requires the enabled key. When enabled, it visits other public HTTPS bookmarks to look for an explicit JSON block. The destination sees the IP address and requested path, including query parameters. Disable Custom Websites to avoid these requests. Redirects and images must stay on the original HTTPS origin. BlobUI checks DNS addresses and pins a public address for each request. Requests need curl with `header_json` support.

Alt+R rebuilds the stylesheet and Ctrl+R reloads Settings data. Refreshes reuse successful metadata for 30 minutes, failures for 15 minutes and images for a day. A rate limit pauses requests to that provider or custom origin for an hour. Layout changes invalidate incompatible metadata. Check Logs for discovery, metadata and image errors.

## When the native bookmark stays

Only inline cards with the exact original URL in both link attributes and the expected card elements receive styles. The bookmark object page exposes shortened text without a trustworthy link target. It keeps its native layout. BlobUI does not change Anytype markup or intercept link clicks.

* GitHub commits need a full SHA. A branch appears only when GitHub reports exactly one branch head. The repository card uses subscribers for watchers and the final contributors page number with one contributor per page.
* Pull requests need complete check runs and commit statuses. GitHub's public review comment count cannot establish how many review threads are resolved. PRs with review comments keep their native bookmark.
* YouTube defaults to Simplified. Expanded cards require public views, likes, dislikes and comments. Public watch pages often omit dislikes.
* Bluesky and X need public post metadata, author details, content labels or sensitivity flags, and all displayed counters. X's public widget response can omit reposts or views. The default filter skips flagged posts. The blur option obscures images and masks a limited word list. It cannot detect unlabeled sensitive content.
* Images must be PNG, JPEG or WebP under the 1 MiB request limit. Refreshes defer work when their time or image cache budgets run out. The generated stylesheet includes at most 200 cards and 16 MiB of embed CSS.

## Validation

Run `cargo test --locked --manifest-path settings-app/Cargo.toml --lib web_embeds` to exercise isolated discovery, validation and rendering and export the CSS fixture. After building Settings, run `node --test settings-app/tests/web-embeds-*.test.cjs settings-app/tests/ui-state.test.cjs`. The browser fixtures use dark mode and simulated native commands.

The optional `public_provider_smoke` test uses fixed public URLs and prints each validation result or fallback reason. Run it with `--ignored --nocapture` and inspect the output. A completed network check does not imply every provider returned a card.
