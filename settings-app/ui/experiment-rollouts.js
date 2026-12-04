export const EXPERIMENT_ROLLOUT_STORAGE_KEY = "blobui.experimentRollouts.v1";

const desktopPlatforms = ["windows", "macos"];
export const experimentRolloutDefinitions = Object.freeze({
  background: Object.freeze({
    variants: Object.freeze({
      normal: Object.freeze({ label: "Variant 1", groups: Object.freeze([
        Object.freeze({ from: 1500, to: 5000, platforms: desktopPlatforms }),
        Object.freeze({ from: 8100, to: 10000, platforms: desktopPlatforms }),
      ]) }),
      "autostart-background": Object.freeze({ label: "Variant 2", groups: Object.freeze([
        Object.freeze({ from: 6000, to: 8000, platforms: desktopPlatforms }),
        Object.freeze({ from: 500, to: 1000, platforms: desktopPlatforms }),
      ]) }),
    }),
  }),
  fullscreen: Object.freeze({
    variants: Object.freeze({
      "fix-resizing": Object.freeze({ label: "Variant 1", groups: Object.freeze([
        Object.freeze({ from: 5000, to: 10000, platforms: desktopPlatforms }),
      ]) }),
      "enable-full-screen": Object.freeze({ label: "Variant 2", groups: Object.freeze([
        Object.freeze({ from: 2500, to: 4500, platforms: desktopPlatforms }),
      ]) }),
    }),
  }),
  liquidGlass: Object.freeze({
    variants: Object.freeze({
      "enable-liquid-glass-ui": Object.freeze({ label: "Variant 1", groups: Object.freeze([
        Object.freeze({ from: 200, to: 1250, platforms: Object.freeze(["macos"]) }),
        Object.freeze({ from: 1, to: 175, platforms: Object.freeze(["windows"]) }),
      ]) }),
    }),
  }),
});

export const experimentRolloutKeys = Object.freeze(Object.keys(experimentRolloutDefinitions));
const platformLabels = { windows: "Windows", macos: "MacOS" };
const memoryStorage = new Map();

function fallbackStorage() {
  return {
    getItem: key => memoryStorage.has(key) ? memoryStorage.get(key) : null,
    setItem: (key, value) => { memoryStorage.set(key, String(value)); },
  };
}

function defaultStorage() {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return fallbackStorage();
    const probe = `${EXPERIMENT_ROLLOUT_STORAGE_KEY}.probe`;
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return fallbackStorage();
  }
}

export function experimentPlatform(navigatorLike = globalThis.navigator) {
  const text = `${navigatorLike?.platform || ""} ${navigatorLike?.userAgent || ""}`;
  if (/win/i.test(text)) return "windows";
  if (/mac/i.test(text)) return "macos";
  return "other";
}

export function validRolloutValue(value) {
  return Number.isInteger(value) && value >= 1 && value <= 10000 ? value : null;
}

function defaultRandom() {
  const crypto = globalThis.crypto;
  if (crypto?.getRandomValues) {
    const values = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / 10000) * 10000;
    do {
      crypto.getRandomValues(values);
    } while (values[0] >= limit);
    return values[0] % 10000 + 1;
  }
  return Math.floor(Math.random() * 10000) + 1;
}

function readStoredRollouts(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(EXPERIMENT_ROLLOUT_STORAGE_KEY) || "null");
    return parsed && typeof parsed === "object" && parsed.experiments && typeof parsed.experiments === "object"
      ? parsed.experiments
      : {};
  } catch {
    return {};
  }
}

export function ensureExperimentRollouts(storage = defaultStorage(), random = defaultRandom) {
  const existing = readStoredRollouts(storage);
  const values = {};
  const created = {};
  let changed = false;
  for (const key of experimentRolloutKeys) {
    const current = validRolloutValue(existing[key]);
    if (current) {
      values[key] = current;
      created[key] = false;
    } else {
      values[key] = validRolloutValue(random(key)) || 10000;
      created[key] = true;
      changed = true;
    }
  }
  if (changed) {
    try { storage.setItem(EXPERIMENT_ROLLOUT_STORAGE_KEY, JSON.stringify({ version: 1, experiments: values })); } catch { /* Session memory still keeps this launch stable. */ }
  }
  return { values, created };
}

export function normalizeExperimentSelection(value, variants) {
  return value === "rollout" || variants.includes(value) ? value : "rollout";
}

export function resolveExperimentVariant(experimentKey, selection, rolloutValue, platform = experimentPlatform()) {
  if (selection !== "rollout") return selection;
  const value = validRolloutValue(rolloutValue);
  const definition = experimentRolloutDefinitions[experimentKey];
  if (!value || !definition) return "disabled";
  for (const [variant, configuration] of Object.entries(definition.variants)) {
    if (configuration.groups.some(group => group.platforms.includes(platform) && value >= group.from && value <= group.to)) return variant;
  }
  return "disabled";
}

export function experimentRolloutSummary(experimentKey, rolloutValue) {
  const value = validRolloutValue(rolloutValue);
  const definition = experimentRolloutDefinitions[experimentKey];
  if (!value || !definition) return "";
  const variants = Object.values(definition.variants).map(configuration => {
    const groups = configuration.groups.map(group => `${group.from}-${group.to} (${group.platforms.map(platform => platformLabels[platform] || platform).join(", ")})`).join(", ");
    return `${configuration.label}: ${groups}`;
  }).join("; ");
  return `Current Rollout: ${variants} - Your rollout: ${value}`;
}
