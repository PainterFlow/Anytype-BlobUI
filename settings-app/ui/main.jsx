import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ComponentCatalog } from "./screens/component-catalog.jsx";
import * as ExperimentRollouts from "./experiment-rollouts.js";

const root = createRoot(document.getElementById("settings-react-root"));
const requestedWindow = new URLSearchParams(window.location.search).get("window");

async function prepareLiquidGlassExperiment() {
  if (requestedWindow) return;
  window.BlobUI = window.BlobUI || {};
  window.BlobUI.ExperimentRollouts = ExperimentRollouts;
  const rollouts = ExperimentRollouts.ensureExperimentRollouts();
  window.__BLOBUI_EXPERIMENT_ROLLOUTS__ = rollouts;
  const forcedEnabled = window.__BLOBUI_LIQUID_GLASS_ENABLED__;
  let enabled = forcedEnabled;
  try {
    const state = await window.__TAURI__?.core?.invoke?.("get_app_state");
    window.__BLOBUI_BOOTSTRAP_APP_STATE__ = state;
    const selection = state?.settings?.liquidGlassExperiment || "rollout";
    const resolved = ExperimentRollouts.resolveExperimentVariant("liquidGlass", selection, rollouts.values.liquidGlass);
    const experimentEnabled = typeof forcedEnabled === "boolean"
      ? forcedEnabled
      : resolved === "enable-liquid-glass-ui" && !(selection === "rollout" && rollouts.created.liquidGlass);
    enabled = experimentEnabled && state?.settings?.disableBetaLiquidGlassUi !== true;
  } catch {
    enabled = forcedEnabled === true;
  }
  if (enabled) {
    document.documentElement.dataset.liquidGlass = "enabled";
    window.__BLOBUI_LIQUID_COMPONENTS__ = await import("./liquid-glass-experiment.jsx");
  } else {
    delete document.documentElement.dataset.liquidGlass;
    delete window.__BLOBUI_LIQUID_COMPONENTS__;
  }
}

async function mount() {
  if (requestedWindow === "component-catalog") {
    flushSync(() => root.render(<ComponentCatalog />));
  } else if (requestedWindow === "liquid-glass-catalog") {
    const { LiquidGlassCatalog } = await import("./screens/liquid-glass-catalog.jsx");
    flushSync(() => root.render(<LiquidGlassCatalog />));
  } else {
    await prepareLiquidGlassExperiment();
    const { SettingsRoot } = await import("./app/settings-root.jsx");
    flushSync(() => root.render(<SettingsRoot />));
  }
}
mount().catch(error => console.error("Could not mount the Settings window.", error));
window.addEventListener("unload", () => root.unmount(), { once: true });
