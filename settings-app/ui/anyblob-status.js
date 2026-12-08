export const SAVE_BUSY_STATUS = "Wait for the current save before changing Anyblob.";

export function clearStaleSaveStatus(status) {
  return status === SAVE_BUSY_STATUS ? "" : status;
}

const CONNECTION_STATUSES = {
  connected: "connected",
  disconnected: "disconnected",
  connecting: "connecting",
  disabled: "disabled",
  notInstalled: "not-installed",
  "not-installed": "not-installed",
};

export function normalizeIntegrationStatus(value, { enabled = false } = {}) {
  if (!value || typeof value !== "object") {
    return { version: null, latestVersion: null, connection: enabled ? "disconnected" : "disabled", everConnected: false };
  }
  const version = typeof value.version === "string" && value.version ? value.version : null;
  const latestVersion = value.updateAvailable === true && typeof value.latestVersion === "string" && value.latestVersion
    ? value.latestVersion
    : null;
  return {
    version,
    latestVersion,
    connection: CONNECTION_STATUSES[value.connection] || "connecting",
    everConnected: value.everConnected === true,
  };
}
