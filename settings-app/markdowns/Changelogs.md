# BlobUI v1.6.0 - What's new?

BlobUI v1.6.0 is finally introducing the long awaited MacOS support.
In addition to that I have remade big parts of the UI with windowed mode being experimental right now.

## General

- BlobUI, Anyblob and BlobUI CLI now all support MacOS. (User#pxlarified & User#PainterFlow)

### UI & Documentation Improvements

- Added documentation for kanban view calculations in the kanban view calculation child tab.
- The onboarding experience and UI have now been remade.
- Massive parts of the UI have been remade.

## Anyblob (v1.3.0 -> v1.4.0)

- Now supports MacOS. (User#pxlarified & User#PainterFlow)

## BlobUI Headless CLI (v1.1.0)

- Now supports MacOS. (User#pxlarified & User#PainterFlow)

## Developer Changelogs

- Added MacOS versions of all scripts & test scripts.
- Added dev docs for making your own custom theme in the section for custom themes under the preferences tab.
- You can now clear the cache in Advanced Settings -> App Settings.

### UI Improvements

- Added re-usable checkmark type.
- Added new button style that has no button shape until hovered, with the disabled variant just having darker text/icons.
- Added new re-usable preview card UI element that is only used in onboarding right now.
- List views are now generalized and detached from kanban views.
- List views have a lot more capabilities.
- Selections have been remade in the backend.
- Added Icons to a variety of elements.
- New Advanced Selector UI element.  
- Moved more UI to ReactJS.
- Improved tab navigation in some places.
- Remade App Settings tab UI and brought it in line with the rest of the UI.
- Experimental Settings now show warnings and explanations.

### Experimental: Re-introduce Fullscreen

- Variant 1: Fixes resizing bugs with the UI.
- Variant 2: Adds the fullscreen button back alongside with F11 and a setting to start the app in windowed mode.

## Bugfixes

- N/A: `Alt+r` does not recalculate kanban calculation view results.
- N/A: A variety of issues with settings migration have been fixed.
- Issue#128: Agents guide restriction is not working in some cases.
- Issue#124: Random warning in v1.5.0 changelogs.

---
*Developers Note: All changes without explicitly denoted credits are made by User#PainterFlow.*
*Extra Credits: Special thanks to User#pxlarified for being generous and providing me with access to SWE-2.1 with infinite usage.*