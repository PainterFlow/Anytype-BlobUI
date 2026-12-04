import assert from "node:assert/strict";
import { test } from "vitest";
import {
  EXPERIMENT_ROLLOUT_STORAGE_KEY,
  ensureExperimentRollouts,
  experimentRolloutSummary,
  resolveExperimentVariant,
} from "./experiment-rollouts.js";

function memoryStorage(initial = null) {
  const data = new Map(initial ? [[EXPERIMENT_ROLLOUT_STORAGE_KEY, initial]] : []);
  return {
    data,
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test("rollout values are assigned once per experiment and never recalculated", () => {
  const storage = memoryStorage();
  const randomValues = { background: 111, fullscreen: 222, liquidGlass: 333 };
  const first = ensureExperimentRollouts(storage, key => randomValues[key]);
  assert.deepEqual(first.values, randomValues);
  assert.deepEqual(first.created, { background: true, fullscreen: true, liquidGlass: true });
  const second = ensureExperimentRollouts(storage, () => 9999);
  assert.deepEqual(second.values, randomValues);
  assert.deepEqual(second.created, { background: false, fullscreen: false, liquidGlass: false });
});

test("existing explicit rollout values are preserved while missing experiments are independently assigned", () => {
  const storage = memoryStorage(JSON.stringify({ version: 1, experiments: { background: 42, fullscreen: 43 } }));
  const result = ensureExperimentRollouts(storage, key => key === "liquidGlass" ? 44 : 99);
  assert.deepEqual(result.values, { background: 42, fullscreen: 43, liquidGlass: 44 });
  assert.deepEqual(result.created, { background: false, fullscreen: false, liquidGlass: true });
});

test("rollout ranges are inclusive, platform-scoped, and fall back to disabled", () => {
  assert.equal(resolveExperimentVariant("background", "rollout", 1500, "windows"), "normal");
  assert.equal(resolveExperimentVariant("background", "rollout", 10000, "macos"), "normal");
  assert.equal(resolveExperimentVariant("background", "rollout", 500, "macos"), "autostart-background");
  assert.equal(resolveExperimentVariant("background", "rollout", 8000, "windows"), "autostart-background");
  assert.equal(resolveExperimentVariant("background", "rollout", 1100, "windows"), "disabled");
  assert.equal(resolveExperimentVariant("fullscreen", "rollout", 5000, "macos"), "fix-resizing");
  assert.equal(resolveExperimentVariant("fullscreen", "rollout", 4500, "windows"), "enable-full-screen");
  assert.equal(resolveExperimentVariant("liquidGlass", "rollout", 175, "windows"), "enable-liquid-glass-ui");
  assert.equal(resolveExperimentVariant("liquidGlass", "rollout", 175, "macos"), "disabled");
  assert.equal(resolveExperimentVariant("liquidGlass", "rollout", 1250, "macos"), "enable-liquid-glass-ui");
  assert.equal(resolveExperimentVariant("liquidGlass", "rollout", 1250, "windows"), "disabled");
  assert.equal(resolveExperimentVariant("background", "normal", 1100, "windows"), "normal", "Manual variants override rollout resolution.");
});

test("rollout summaries use the documented variant and platform format", () => {
  assert.equal(
    experimentRolloutSummary("liquidGlass", 100),
    "Current Rollout: Variant 1: 200-1250 (MacOS), 1-175 (Windows) - Your rollout: 100",
  );
  assert.match(experimentRolloutSummary("background", 1500), /Variant 1: 1500-5000 \(Windows, MacOS\), 8100-10000 \(Windows, MacOS\); Variant 2: 6000-8000 \(Windows, MacOS\), 500-1000 \(Windows, MacOS\)/);
});
