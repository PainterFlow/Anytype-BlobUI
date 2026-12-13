# BlobUI v1.8.0 - Now Feature Complete

BlobUI is now feature complete. All originally planned features are now implemented.
BlobUI v1.8.0 fixes a lot of bugs, rolls out almost all experiments and adds custom embeds.

I will keep maintaining BlobUI, patching bugs, updating it to new versions and perhaps implementing a new cool feature here and there, but that's it for now.

## NEW: Custom Embeds

- BlobUI now has custom embeds for specific websites.
- Websites can also provide their own embeds.
- In order to bypass GitHubs 60 unverified requests per hour and be able to check privat repos, you can add a GitHub PAT token in the API settings.

## Anyblob (v1.4.6)

- Only bugfixes.

## Developer Changelogs

- Rolled out all experiments except for the liquid glass experiment.
- Remade Logs, there is now a logs folder.
- Added a new setting in Advanced Settings -> App Settings -> Ultra Advanced -> "Advanced Logs".
    - Sends logs related to custom embeds providers.

## Bugfixes

- Fixed a lot of undocumented issues with Linux support.
- Fixed a lot of undocumented issues with the experimental liquid glass UI.
- N/A: When "filter incomplete tasks" is enabled then other non-task items are not shown.
- Issue#153: Sometimes, old stale logs remain in the logs.
- Issue#152: Exporting shows a \\?\... before the actual path.

---
*Developers Note: All changes without explicitly denoted credits are made by User#PainterFlow.*
*Extra Credits: Special thanks to User#pxlarified for being generous and providing me with access to SWE-2.1 with infinite usage.*