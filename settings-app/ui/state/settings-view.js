import { resolveExperimentVariant } from "../experiment-rollouts.js";

export const pageTitles = Object.freeze({
  preferences: "Preferences",
  accessibility: "Accessibility",
  "calendar-events": "Calendar Events",
  "kanban-views": "Kanban Views",
  advanced: "Advanced Settings",
  codex: "Anyblob",
  "blob-pages": "Blob-Pages",
  "web-embeds": "Web Embeds",
});

const bootstrapSettings = typeof window !== "undefined" ? window.__BLOBUI_BOOTSTRAP_APP_STATE__?.settings || {} : {};
const bootstrapRollouts = typeof window !== "undefined" ? window.__BLOBUI_EXPERIMENT_ROLLOUTS__?.values || {} : {};
function initialExperiment(value, variants) {
  return value === "rollout" || variants.includes(value) ? value : "rollout";
}
const initialBackgroundExperiment = initialExperiment(bootstrapSettings.backgroundExperiment, ["normal", "autostart-background"]);
const initialFullscreenExperiment = initialExperiment(bootstrapSettings.fullscreenExperiment, ["fix-resizing", "enable-full-screen"]);
const initialLiquidGlassExperiment = initialExperiment(bootstrapSettings.liquidGlassExperiment, ["disabled", "enable-liquid-glass-ui"]);

export function createSettingsView() {
  const listeners = new Set();
  let snapshot = {
    page: "preferences", preferenceTab: 0, calendarTab: 0, kanbanTab: 0, advancedTab: 0,
    customThemes: [], themeDirectory: "", customThemeDisabled: true,
    documentationOpened: false, releaseNotesMedia: null,
    logRows: [], logSeverity: "info", copyLogsCopied: false, logOpen: false, helpOpen: false, shortcutRows: [],
    creditsOpen: false, restartVisible: false, restartDisabled: true, developerModeDisabled: true,
    startupMode: "off", startupModeDisabled: true,
    backgroundExperiment: initialBackgroundExperiment, backgroundExperimentDisabled: true, backgroundExperimentEffective: resolveExperimentVariant("background", initialBackgroundExperiment, bootstrapRollouts.background),
    fullscreenExperiment: initialFullscreenExperiment, fullscreenExperimentEffective: resolveExperimentVariant("fullscreen", initialFullscreenExperiment, bootstrapRollouts.fullscreen),
    liquidGlassExperiment: initialLiquidGlassExperiment, liquidGlassExperimentEffective: resolveExperimentVariant("liquidGlass", initialLiquidGlassExperiment, bootstrapRollouts.liquidGlass), liquidGlassExperimentDisabled: true, liquidGlassActive: typeof document !== "undefined" && document.documentElement.dataset.liquidGlass === "enabled",
    experimentRollouts: { ...bootstrapRollouts },
    kanbanStyle: "default", kanbanStyleDisabled: true,
    saveVisible: false, saveDisabled: true, discardDisabled: true, saveBusy: false, settingsControlsDisabled: true, calendarColorsDisabled: true,
    blobuiVersionLabel: "BlobUI version", anytypeVersionLabel: "Anytype version",
    updateVersionText: "", updateStatusText: "Loading update settings…", updateStatusError: false,
    checkUpdatesLabel: "Check for updates", checkUpdatesDisabled: true,
    updateNowVisible: false, updateNowDisabled: false, updateNowTitle: "Update now",
    updaterControlsDisabled: false, automaticUpdatesChecked: false, automaticChecksChecked: false,
    backupActionsDisabled: true, blobBackupStatusText: "", blobBackupStatusError: false,
    installDirectoryValue: "", installDirectoryDisabled: false, installDirectoryInvalid: false, installDirectoryBusy: false,
    clearCacheDisabled: true, uninstallDisabled: false, updaterSettingsError: "",
    bannerChooseLabel: "Choose image", bannerControlsDisabled: true, bannerResetVisible: false,
    settingsFields: {
      "font-family": "", "code-font-family": "", "accent-value": "",
      "enable-custom-themes": false, "based-theme": "auto", "custom-theme": "", "theme-color-value": "#191918",
      "include-selections": false, "native-accent": false, "reduced-motion": false,
      "tab-hover-effect": false, "link-hover-effect": false, "object-mention-hover-effect": false,
      "collapsed-categories": false, "calendar-colors-enabled": true, "developer-mode": false, "advanced-logs": false,
      "disable-beta-liquid-glass-ui": false,
    },
  };
  function update(patch) {
    if (Object.entries(patch).every(([key, value]) => snapshot[key] === value)) return;
    snapshot = { ...snapshot, ...patch };
    listeners.forEach(listener => listener());
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update,
    updateSettingsFields(patch) {
      if (Object.entries(patch).every(([key, value]) => snapshot.settingsFields[key] === value)) return;
      update({ settingsFields: { ...snapshot.settingsFields, ...patch } });
    },
  };
}
