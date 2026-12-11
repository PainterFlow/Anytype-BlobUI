# BlobUI v1.7.0 - What's new?

Welcome to BlobUI v1.7.0, we're nearing the end of the planned features for BlobUI. In 2027, it is very likely that I will no longer be 100% actively working on BlobUI.
I will keep maintaining BlobUI, updating it to new versions, occasionally adding a feature, fixing bugs, but no more big updates anytime soon.
It is time to move on, I got a lot more planned and BlobUI definitely served it's purpose of teaching me App development.

But it's not yet over, this update improves a variety of existing features alongside adding experimental Liquid Glass UI(because why not) and also implements the Blob Pages browser extension.
Blob Pages is available in the firefox store and supports both chromium and firefox based browsers on both MacOS and Windows. It improves Anytype pages, allows bookmark syncing and fixes many quality of live issues in Anytype pages.

BlobUI v1.8.0 will be the final update for now and I think it's gonna be a banger. I had this feature in the back of my mind since day 1 and I've been itching to find the right time to add it.
BlobUI is intended to finish it's main development phase before christmas.

## General

- Added Credits button in the info menu in the bottom right.
- Anyblob now has a integration status label to show the connection status.
- Remade onboarding experience.

## Introducing BlobUI Pages (Anytype browser extension) (v1.1.8)

- Supports Chromium based browsers and firefox based browsers.
- Sync bookmarks with Anytype.
- Fixes things with Anytype pages and adds qol changes for Anytype pages.
    - Change the font in Anytype pages.
    - Switch between light and dark mode.
    - Fixed some random UI bugs.

*Developers Note: BlobUI is currently unavailable in the chrome extension store.*

## Anyblob (v1.4.3)

- Guides now have to be re-read every 24h for each chat.

### Known Issue

- The low quality Anyblob icon that is displayed in chats is an issue on codex’s side.

## New Experiment: Liquid Glass UI

- Uses [Glisse](https://glisse.kelvinzhang.com/) for accurate Liquid Glass UI.
- Incase you are a part of the rollout, you can easily turn it off in Advanced Settings -> App Settings -> Ultra Advanced.

*Developers Note: This new UI is not intended to replace the current one, I just kinda want to try out Liquid Glass UI.*

## Developer Changelogs

- Moved a lot more stuff from JS to ReactJS and Rust.
- Added a new UI element for checking the status of integrations.
- Added F4 developer shortcut to make the restart button for BlobUI appear.
- Improved look of the build script.
- Added CI git workflows for publish and signing the browser extensions 
- Added developer mode(off by default), which toggles the following:
    - Experiments Tab Visibility(experiments remain active/inactive in the background)
    - All developer shortcuts(F4, F8, F9, F10).
- Added an experiment rollout system.

## Bugfixes

- Issue#150: Widget deletion asks for approval even when approval is set to never ask.
- Issue#140: The logs button weirdly expands to the left slightly when opening the app using the liquid glass UI experiment.
- Issue#139: List views weirdly flicker when the searchbar dissappears due to searching when using the liquid glass experiment.
- Issue#135: The "Color by property" modal is really buggy when using the liquid glass glisse UI experiment.
- Issue#131: The roundness of corners is not universal.
- Issue#130: `Changelogs.md` is the only capitalized markdown file.

---
*Developers Note: All changes without explicitly denoted credits are made by User#PainterFlow.*
*Extra Credits: Special thanks to User#pxlarified for being generous and providing me with access to SWE-2.1 with infinite usage.*
