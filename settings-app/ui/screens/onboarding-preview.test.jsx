import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

let Onboarding;

beforeAll(async () => {
  window.BlobUI = window.BlobUI || {};
  ({ Onboarding } = await import("./shell.jsx"));
});

afterEach(cleanup);

describe("Onboarding previews", () => {
  it("renders all four previews as text only and shows the interface preview by default", () => {
    const { container } = render(<Onboarding />);
    const card = container.querySelector(".onboarding-preview");
    const keys = ["interface", "annoying", "codex", "notion"];

    expect(card.querySelectorAll(".onboarding-preview-page")).toHaveLength(keys.length);
    for (const [index, key] of keys.entries()) {
      const preview = card.querySelector("#onboarding-preview-" + key);
      expect(preview.hidden).toBe(index !== 0);
      expect(preview.querySelector("h2").textContent.trim()).not.toBe("");
      expect(preview.querySelector("p").textContent.trim()).not.toBe("");
    }
    expect(card.querySelector("img, picture, svg, video, canvas")).toBeNull();
  });
});
