import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ComponentCatalog } from "./screens/component-catalog.jsx";

const root = createRoot(document.getElementById("settings-react-root"));
const requestedWindow = new URLSearchParams(window.location.search).get("window");

async function prepareLiquidGlassExperiment() {
  if (requestedWindow) return;
  let enabled = window.__BLOBUI_LIQUID_GLASS_ENABLED__;
  if (typeof enabled !== "boolean") {
    try {
      const state = await window.__TAURI__?.core?.invoke?.("get_app_state");
      window.__BLOBUI_BOOTSTRAP_APP_STATE__ = state;
      enabled = state?.settings?.liquidGlassExperiment === "enable-liquid-glass-ui";
    } catch {
      enabled = false;
    }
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
