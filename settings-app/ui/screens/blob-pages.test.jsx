import React from "react";
import { act, render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import markedSource from "../vendor/marked.umd.js?raw";
import markdownSource from "../markdown.js?raw";
import guideMarkdown from "../../markdowns/blob-pages-guide.md?raw";
import mediaManifest from "../../markdowns/md-images.yaml?raw";
import { BlobPagesIntegration } from "./blob-pages.jsx";
import { ControllersProvider } from "../state/controllers-context.jsx";

beforeAll(() => {
  window.BlobUI = window.BlobUI || {};
  window.eval(markedSource);
  window.eval(markdownSource);
});

function draftSnapshot() {
  return {
    loaded: true,
    locked: false,
    enabled: true,
    bookmarkEnabled: true,
    bookmarkDirection: "anytypeToBrowser",
    bookmarkSpaceId: "space-1",
    bookmarkSpaces: [{ id: "space-1", name: "Personal", hasBookmarks: true }],
    bookmarkSpacesLoaded: true,
    bookmarkSpacesError: "",
  };
}

function renderPage({ connection = "connected", everConnected = true } = {}) {
  const snapshot = draftSnapshot();
  const blobPagesDraft = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    load: vi.fn(async () => ({ enabled: true })),
    loadSpaces: vi.fn(async () => ({ spaces: snapshot.bookmarkSpaces })),
    change: vi.fn(),
  };
  const backend = { connection, everConnected, version: null, latestVersion: null, updateAvailable: false };
  const api = {
    invoke: vi.fn(async command => {
      if (command === "blob_pages_integration_status") return { installed: true, enabled: true, ...backend, errors: [] };
      return {};
    }),
  };
  const reloadHandlers = new Set();
  const appReload = {
    register: vi.fn(handler => {
      reloadHandlers.add(handler);
      return () => reloadHandlers.delete(handler);
    }),
    run: () => Promise.allSettled([...reloadHandlers].map(handler => Promise.resolve().then(() => handler({ checkUpdates: true })))),
  };
  const codex = { subscribe: () => () => {}, getSnapshot: () => api };
  render(<ControllersProvider controllers={{ codex, blobPagesDraft, appReload }}>
    <BlobPagesIntegration />
  </ControllersProvider>);
  return { blobPagesDraft, api, backend, appReload };
}

function markdownResponse(markdown) {
  return { ok: true, text: async () => markdown };
}

function stubGuideFetch() {
  vi.stubGlobal("fetch", vi.fn(async url => {
    if (String(url).includes("blob-pages-guide.md")) return markdownResponse(guideMarkdown);
    if (String(url).includes("md-images.yaml")) return markdownResponse(mediaManifest);
    return { ok: false, status: 404, text: async () => "" };
  }));
}

function liquidComponentMocks(overrides = {}) {
  return {
    LiquidGlassCombobox: React.forwardRef(({ id, className, value, items, ...props }, ref) => {
      const selected = items?.find(item => String(item.value) === String(value));
      return <input ref={ref} id={id} className={className} role="combobox" aria-label={props["aria-label"]} value={selected?.plainLabel || ""} readOnly />;
    }),
    LiquidGlassSelect: React.forwardRef((props, ref) => <button ref={ref} type="button" aria-label={props["aria-label"]} />),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.liquidGlass;
  delete window.__BLOBUI_LIQUID_COMPONENTS__;
});

describe("Blob-Pages bookmark settings", () => {
  it("uses the boxed controls and advanced selector in the standard UI", async () => {
    renderPage();
    expect(await screen.findByText("Bookmark")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Enable bookmark syncing" }).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Syncing Way" })).toBeTruthy();
    const space = screen.getByRole("combobox", { name: "Default Space" });
    expect(space.closest(".advanced-selector")).toBeTruthy();
    expect(space.value).toBe("Personal");
  });

  it("uses the Liquid Glass combobox for the default space", async () => {
    document.documentElement.dataset.liquidGlass = "enabled";
    window.__BLOBUI_LIQUID_COMPONENTS__ = liquidComponentMocks();
    renderPage();
    expect(await screen.findByText("Bookmark")).toBeTruthy();
    const space = screen.getByRole("combobox", { name: "Default Space" });
    expect(space.closest(".glisse-picker-root")).toBeTruthy();
    expect(space.value).toBe("Personal");
  });

  it("renders the reusable Markdown installation guide without the former custom content", async () => {
    stubGuideFetch();
    const { api } = renderPage();

    fireEvent.click(screen.getByRole("button", { name: "General help" }));

    const dialog = await screen.findByRole("dialog", { name: "Blob-Pages installation" });
    await waitFor(() => expect(dialog.textContent).toContain("How to install Blob Pages"));
    expect(dialog.classList.contains("release-notes-dialog")).toBe(true);
    expect(dialog.textContent).toContain("Blob Pages is not available on the chrome extension store");
    expect(dialog.querySelector('a[href="https://github.com/PainterFlow/Anytype-BlobUI/releases"]')).not.toBeNull();
    expect(dialog.textContent).not.toContain("Browser extensions require explicit installation in your browser.");
    expect(dialog.textContent).not.toContain("Show Chromium extension folder");
    expect(dialog.textContent).not.toContain("Temporary Firefox add-ons are removed when Firefox restarts.");
    expect(api.invoke.mock.calls.some(([command]) => command === "blob_pages_install_info" || command === "reveal_blob_pages_extension")).toBe(false);
  });

  it("passes the Markdown installation guide through the Liquid Glass compatibility modal", async () => {
    stubGuideFetch();
    document.documentElement.dataset.liquidGlass = "enabled";
    const modalProps = [];
    const LiquidGlassCompatModal = ({ dialogRef, liquidTitle, id, className, children, ...props }) => {
      modalProps.push({ liquidTitle, id, className, role: props.role });
      return <section ref={dialogRef} id={id} className={className} role={props.role} aria-modal={props["aria-modal"]}
        aria-labelledby={props["aria-labelledby"]} tabIndex={props.tabIndex}>{children}</section>;
    };
    window.__BLOBUI_LIQUID_COMPONENTS__ = liquidComponentMocks({ LiquidGlassCompatModal });
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "General help" }));

    const dialog = await screen.findByRole("dialog", { name: "Blob-Pages installation" });
    await waitFor(() => expect(dialog.textContent).toContain("How to install Blob Pages"));
    expect(modalProps.at(-1)).toMatchObject({
      liquidTitle: "Blob-Pages installation",
      id: "blob-pages-guide-dialog",
      role: "dialog",
    });
    expect(modalProps.at(-1).className).toContain("release-notes-dialog");
    expect(document.getElementById("blob-pages-guide-dialog-backdrop")).toBeTruthy();
  });

  it("refreshes the integration status when the app reload handler runs", async () => {
    const { backend, appReload, api } = renderPage();
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(appReload.register).toHaveBeenCalled();

    backend.connection = "disconnected";
    const statusesBefore = api.invoke.mock.calls.filter(([command]) => command === "blob_pages_integration_status").length;
    await act(async () => { await appReload.run(); });
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    const statusesAfter = api.invoke.mock.calls.filter(([command]) => command === "blob_pages_integration_status").length;
    expect(statusesAfter).toBeGreaterThan(statusesBefore);
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it("shows red Unknown when unreported and refreshes the browser version without reloading the draft", async () => {
    const { backend, appReload, blobPagesDraft, api } = renderPage();
    expect((await screen.findByText("Unknown")).classList.contains("integration-status-version-unknown")).toBe(true);
    Object.assign(backend, { version: "1.1.6", latestVersion: "1.1.7", updateAvailable: true });
    await act(async () => { await appReload.run(); });
    expect(await screen.findByText("1.1.6")).toBeTruthy();
    expect(screen.getByText("1.1.7").classList.contains("integration-status-latest-version")).toBe(true);
    const draftLoads = blobPagesDraft.load.mock.calls.length;
    Object.assign(backend, { version: "1.1.7", latestVersion: null, updateAvailable: false });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.invoke).toHaveBeenCalledWith("blob_pages_integration_status", { statusOnly: true });
    expect(screen.getByText("1.1.7").classList.contains("integration-status-version")).toBe(true);
    expect(blobPagesDraft.load.mock.calls.length).toBe(draftLoads);
  });

  it("only opens the installation guide for clients that never connected", async () => {
    const guideVisible = () => {
      const dialog = document.querySelector("#blob-pages-guide-dialog");
      return !!dialog && !dialog.closest(".confirm-backdrop")?.hidden;
    };
    const { unmount } = render(<ControllersProvider controllers={buildGuideHarness({ everConnected: true })}>
      <BlobPagesIntegration />
    </ControllersProvider>);
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(guideVisible()).toBe(false);
    unmount();

    render(<ControllersProvider controllers={buildGuideHarness({ everConnected: false })}>
      <BlobPagesIntegration />
    </ControllersProvider>);
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(guideVisible()).toBe(true);
  });
});

function buildGuideHarness({ everConnected }) {
  const snapshot = draftSnapshot();
  const blobPagesDraft = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    load: vi.fn(async () => ({ enabled: true })),
    loadSpaces: vi.fn(async () => ({ spaces: snapshot.bookmarkSpaces })),
    change: vi.fn(),
  };
  const api = {
    invoke: vi.fn(async command => {
      if (command === "blob_pages_integration_status") return { installed: true, enabled: true, connection: "disconnected", everConnected, errors: [] };
      return {};
    }),
  };
  const codex = { subscribe: () => () => {}, getSnapshot: () => api };
  return { codex, blobPagesDraft, appReload: { register: () => () => {} } };
}
