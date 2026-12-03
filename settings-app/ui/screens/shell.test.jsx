import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppDialogs, Sidebar } from "./shell.jsx";

afterEach(cleanup);

describe("Settings sidebar shell state", () => {
  it("renders log and help popover visibility from React state", () => {
    const props = {
      navigation: <nav />,
      saveVisible: false,
      saveDisabled: true,
      discardDisabled: true,
      saveBusy: false,
      logRows: [{ level: "info", text: "[10:00:00] Info Ready" }],
      logSeverity: "info",
    };
    const { rerender } = render(<Sidebar {...props} logOpen helpOpen />);

    expect(document.getElementById("log-popup").hidden).toBe(false);
    expect(document.getElementById("log-button").getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("help-popup").hidden).toBe(false);
    expect(document.getElementById("help-button").getAttribute("aria-expanded")).toBe("true");

    rerender(<Sidebar {...props} logOpen={false} helpOpen={false} />);
    expect(document.getElementById("log-popup").hidden).toBe(true);
    expect(document.getElementById("log-button").getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("help-popup").hidden).toBe(true);
    expect(document.getElementById("help-button").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("Release notes dialog controls", () => {
  it("renders an accessible close button in the top-left close-control slot", () => {
    render(<AppDialogs formulaContent={null} releaseContent={null} guideContent={null} shortcutRows={[]} onShortcutCapture={() => {}} />);

    const close = document.getElementById("release-notes-close");
    expect(close).not.toBeNull();
    expect(close.getAttribute("aria-label")).toBe("Close release notes");
    expect(close.className.split(/\s+/)).toContain("release-notes-close");
  });
});
