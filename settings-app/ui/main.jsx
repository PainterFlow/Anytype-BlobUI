import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { SettingsRoot } from "./app/settings-root.jsx";
import { ComponentCatalog } from "./screens/component-catalog.jsx";

const root = createRoot(document.getElementById("settings-react-root"));
const requestedWindow = new URLSearchParams(window.location.search).get("window");
async function mount() {
  if (requestedWindow === "component-catalog") {
    flushSync(() => root.render(<ComponentCatalog />));
  } else if (requestedWindow === "liquid-glass-catalog") {
    const { LiquidGlassCatalog } = await import("./screens/liquid-glass-catalog.jsx");
    flushSync(() => root.render(<LiquidGlassCatalog />));
  } else {
    flushSync(() => root.render(<SettingsRoot />));
  }
}
mount().catch(error => console.error("Could not mount the Settings window.", error));
window.addEventListener("unload", () => root.unmount(), { once: true });
