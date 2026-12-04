import React from "react";
import { HelpTooltip } from "./help-tooltip.jsx";
import "./integration-status-check.css";

const STATUS_LABELS = {
  connected: "Connected",
  disconnected: "Disconnected",
  connecting: "Connecting…",
  "not-installed": "Not installed",
  disabled: "Disabled",
};

function normalizeStatus(status) {
  return Object.prototype.hasOwnProperty.call(STATUS_LABELS, status) ? status : "connecting";
}

export function IntegrationStatusCheck({
  label,
  status = "connecting",
  version = null,
  latestVersion = null,
  updateHelpText = null,
  updateHelpLabel = null,
  className = "",
  ...attributes
}) {
  const normalized = normalizeStatus(status);
  const showVersion = normalized !== "not-installed" && typeof version === "string" && version.length > 0;
  const updateAvailable = showVersion && typeof latestVersion === "string" && latestVersion.length > 0 && latestVersion !== version;
  return <div className={`settings-row integration-status-check ${className}`.trim()} {...attributes}>
    <span className="integration-status-copy">
      <span className="integration-status-label">{label}</span>
      {updateAvailable && updateHelpText && <HelpTooltip label={updateHelpLabel || `${label} update help`} text={updateHelpText} />}
    </span>
    <span className="integration-status-value" role="status" aria-live="polite">
      {showVersion && <span className="integration-status-version">{version}</span>}
      {updateAvailable && <>
        <span className="integration-status-update-arrow"> -&gt; </span>
        <span className="integration-status-latest-version">{latestVersion}</span>
      </>}
      {showVersion && <span className="integration-status-separator" aria-hidden="true">·</span>}
      <span className={`integration-status-state integration-status-${normalized}`}>{STATUS_LABELS[normalized]}</span>
    </span>
  </div>;
}
