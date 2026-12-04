import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LiquidGlassCatalog } from "./liquid-glass-catalog.jsx";

const originalMatchMedia = window.matchMedia;
const originalResizeObserver = window.ResizeObserver;
const originalGetContext = HTMLCanvasElement.prototype.getContext;

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = () => null;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: query => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }),
  });
  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
  Object.defineProperty(window, "ResizeObserver", { configurable: true, value: originalResizeObserver });
});

describe("Liquid Glass component catalog", () => {
  it("renders interactive Glisse examples over a marked glass backdrop", () => {
    render(<LiquidGlassCatalog onClose={() => {}} />);

    expect(screen.getByRole("main", { name: "Liquid Glass component catalog" })).toBeTruthy();
    expect(document.querySelector("[data-glisse-backdrop]")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Enable liquid glass" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Dark" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Volume" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Components" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open dialog" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open modal" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open sheet" })).toBeTruthy();
  });

  it("requests close from its titlebar and Escape key", () => {
    const onClose = vi.fn();
    render(<LiquidGlassCatalog onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Close Liquid Glass component catalog" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
