import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { SettingsRoot } from "./app/settings-root.jsx";
import { ComponentCatalog } from "./screens/component-catalog.jsx";

const root = createRoot(document.getElementById("settings-react-root"));
const requestedWindow = new URLSearchParams(window.location.search).get("window");
if (requestedWindow === "component-catalog") {
  flushSync(() => root.render(<ComponentCatalog />));
} else {
  flushSync(() => root.render(<SettingsRoot />));
}
window.addEventListener("unload", () => root.unmount(), { once: true });
