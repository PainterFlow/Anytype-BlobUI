import React from "react";
import { act, render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlobPagesIntegration } from "./blob-pages.jsx";
import { ControllersProvider } from "../state/controllers-context.jsx";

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
  const backend = { connection, everConnected };
  const api = {
    invoke: vi.fn(async command => {
      if (command === "blob_pages_integration_status") return { installed: true, enabled: true, connection: backend.connection, everConnected: backend.everConnected, errors: [] };
      if (command === "blob_pages_install_info") return {};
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

afterEach(() => {
  cleanup();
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
    window.__BLOBUI_LIQUID_COMPONENTS__ = {
      LiquidGlassCombobox: React.forwardRef(({ id, className, value, items, ...props }, ref) => {
        const selected = items?.find(item => String(item.value) === String(value));
        return <input ref={ref} id={id} className={className} role="combobox" aria-label={props["aria-label"]} value={selected?.plainLabel || ""} readOnly />;
      }),
      LiquidGlassSelect: React.forwardRef((props, ref) => <button ref={ref} type="button" aria-label={props["aria-label"]} />),
    };
    renderPage();
    expect(await screen.findByText("Bookmark")).toBeTruthy();
    const space = screen.getByRole("combobox", { name: "Default Space" });
    expect(space.closest(".glisse-picker-root")).toBeTruthy();
    expect(space.value).toBe("Personal");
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
      if (command === "blob_pages_install_info") return {};
      return {};
    }),
  };
  const codex = { subscribe: () => () => {}, getSnapshot: () => api };
  return { codex, blobPagesDraft, appReload: { register: () => () => {} } };
}
