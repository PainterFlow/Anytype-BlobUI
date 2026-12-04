# BlobUI v1.7.0 - What's new?

*insert random ah text*

## General

- Added Credits button in the info menu in the bottom right.
- Anyblob now has a integration status label to show the status.

## Introducing BlobUI Pages (Anytype browser extension) (v1.0.0)

- Supports Chromium based browsers and firefox based browsers.
- Fixes things with Anytype pages and adds qol changes for Anytype pages.
    - Change the font in Anytype pages.
    - Switch between light and dark mode.
    - Fixed some random UI bugs.
- Sync bookmarks with Anytype.

## New Experiment: Liquid Glass UI

- Uses [Glisse](https://glisse.kelvinzhang.com/) for accurate Liquid Glass UI.

*Developers Note: This new UI is not intended to replace the current one, I just kinda want to try out Liquid Glass UI.*

### Known Issues with the experimental Liquid Glass UI

- Issue#135: The color property modal in the calendar event coloring by property settings tab is really buggy, but still usable.

## Developer Changelogs

- Moved a lot more stuff from JS to ReactJS and Rust.
- Added a new UI element for checking the status of integrations.
- Added F4 developer shortcut to make the restart button for BlobUI appear.
- Added developer mode(off by default), which toggles the following:
    - Experiments Tab Visibility(experiments remain active/inactive in the background)
    - All developer shortcuts(F4, F8, F9, F10).

### Experiment Rollout System

- Added an experiment rollout system.

## Bugfixes

- Issue#131: The roundness of corners is not universal.
- Issue#130: `Changelogs.md` is the only capitalized markdown file.

---
*Developers Note: All changes without explicitly denoted credits are made by User#PainterFlow.*
*Extra Credits: Special thanks to User#pxlarified for being generous and providing me with access to SWE-2.1 with infinite usage.*