## Rules:
- Never modify files outside this workspace.
- Use `scripts/Build-Installer.ps1` to build the installer and `scripts/Build-App.ps1 -s -c` to build the app.
- When building the Settings app, always run `scripts/Build-App.ps1 -s -c`.
- Make sure to preserve existing changes!
- When making UI, always check `./settings-app/UI_REFERENCE.md` and make sure to follow Anytypes UI philosophy.
- Make sure to always test and build/compile the app after you finished implementing the feature.
- Anytypes v1 API is completely banned.
- Never modify files under `./settings-app/markdowns/*` unless I explicitly request it in my prompt.
- When modifying Anyblob behavior or its MCP/API integration, bump the anyblob minor version(minor = the last version, the `x.x.THIS-ONE`) in the last edit even if I forgot to specify an exact version for anyblob(if I do specify one then bump it to that version). Settings UI changes that only expose existing Anyblob behavior do not require a version bump. 
- Only use Liquid Glass Glisse UI and it's skills when I explicitly request it!

## Branch synchronization
- Dev must contain every feature and bugfix on main, plus ongoing development work.
- Target feature and bugfix pull requests at dev. Release main from dev.
- If a fix lands directly on main, merge main into dev before continuing development, then merge dev into active feature branches.
- Before handoff, verify that origin/main is an ancestor of dev and dev is an ancestor of the active feature branch. Preserve both branches' features when resolving conflicts.

## App safety and validation
- Never terminate, restart, or automate the user's running Anytype instance. Do not run live app smoke tests without explicit permission. Use isolated workspace fixtures for validation.
- Keep previews and validation in dark mode. Never switch the user's apps or system to light mode.
- Minimize compilations. Run focused checks first, batch changes, then build once for handoff. Rebuild only for a new compile failure or a material change that requires it; do not rebuild repeatedly for routine checks.
