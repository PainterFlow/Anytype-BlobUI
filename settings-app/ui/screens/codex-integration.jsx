import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { clearStaleSaveStatus, normalizeIntegrationStatus } from "../anyblob-status.js";
import { HelpTooltip } from "../shared/help-tooltip.jsx";
import { IntegrationStatusCheck } from "../shared/integration-status-check.jsx";
import { SettingsHeading, SettingsRow, Switch } from "../shared/settings-controls.jsx";
import { SettingsDialog } from "../shared/settings-dialog.jsx";
import { loadMarkdownFile, MarkdownView } from "./documentation.jsx";
import { useControllers } from "../state/controllers-context.jsx";
import "./codex-integration.css";

const AGENTS_GUIDE_TOOLTIP = 'For each space, you can create an object of any type(unless it is a collection/query) called "agents guide" the agent will always read all objects with that name before using Anyblob and will follow that objects guidelines like AGENTS.md.';
const ANYBLOB_UPDATE_TOOLTIP = "You can update Anyblob in your Plugin Settings in the Codex app. Once you are there select the Marketplaces tab and press the upgrade button.";

export function CodexIntegration() {
  const controllers = useControllers();
  const page = controllers.codex;
  const draftController = controllers.anyblobDraft;
  const api = useSyncExternalStore(page.subscribe, page.getSnapshot, page.getSnapshot);
  const draft = useSyncExternalStore(draftController.subscribe, draftController.getSnapshot, draftController.getSnapshot);
  const { enabled } = draft;
  const [status, setStatus] = useState("");
  const [integrationStatus, setIntegrationStatus] = useState({ version: null, latestVersion: null, connection: "connecting" });
  const [guideOpen, setGuideOpen] = useState(false);
  const [guide, setGuide] = useState(null);
  const [guideError, setGuideError] = useState(false);
  const refreshEpoch = useRef(0);

  useEffect(() => {
    if (!guideOpen || guide) return undefined;
    let active = true;
    loadMarkdownFile("./anyblob-guide.md")
      .then(result => { if (active) setGuide(result); })
      .catch(() => { if (active) setGuideError(true); });
    return () => { active = false; };
  }, [guideOpen, guide]);

  const refresh = async () => {
    if (!api) return;
    const epoch = ++refreshEpoch.current;
    setIntegrationStatus(current => ({ ...current, connection: "connecting" }));
    try {
      const [integration, base] = await Promise.all([
        api.invoke("anyblob_integration_status"),
        draftController.load(),
      ]);
      if (epoch === refreshEpoch.current) {
        setIntegrationStatus(normalizeIntegrationStatus(integration, { enabled: base?.enabled === true }));
        setStatus(clearStaleSaveStatus);
      }
    } catch (error) {
      if (epoch === refreshEpoch.current) {
        setIntegrationStatus(current => ({ ...current, connection: "disconnected" }));
        setStatus(String(error.message || error));
      }
    }
  };

  useEffect(() => {
    if (!api) return undefined;
    void refresh();
    return () => { refreshEpoch.current++; };
  }, [api]);

  useEffect(() => controllers.appReload?.register(refresh), [api]);

  useEffect(() => {
    const listener = () => { void refresh(); };
    window.addEventListener("blobui-codex-integration-refresh", listener);
    return () => window.removeEventListener("blobui-codex-integration-refresh", listener);
  }, [api]);

  function configure(value) {
    draftController.change({ enabled: value });
  }

  if (!api) return null;
  return <>
    <SettingsHeading title="Anyblob" helpDialogId="anyblob-guide-dialog"
      onHelpClick={() => { setGuideError(false); setGuideOpen(true); }} />
    <div className="settings-list anyblob-integration-settings">
      <Switch id="enable-anyblob" label="Enable Anyblob" className="native-accent-control settings-row"
        checked={enabled} disabled={draft.locked} onChange={configure} />
      <IntegrationStatusCheck label="Anyblob Status" status={integrationStatus.connection}
        version={integrationStatus.version} latestVersion={integrationStatus.latestVersion}
        updateHelpLabel="Anyblob update help" updateHelpText={ANYBLOB_UPDATE_TOOLTIP} />
    </div>
    <p className="input-hint" role="status" id="anyblob-integration-status">{status}</p>
    <SettingsDialog id="anyblob-guide-dialog" title="Anyblob setup guide" open={guideOpen}
      onClose={() => setGuideOpen(false)} className="release-notes-dialog">
      {guide ? <MarkdownView {...guide} className="release-notes-content markdown-content" />
        : <p role="status">{guideError ? "Could not load the Anyblob setup guide." : "Loading the setup guide…"}</p>}
    </SettingsDialog>
  </>;
}

export function AnyblobAdvancedSettings() {
  const { anyblobDraft: draftController } = useControllers();
  const draft = useSyncExternalStore(draftController.subscribe, draftController.getSnapshot, draftController.getSnapshot);
  const { enabled, agentsGuide } = draft;
  return <>
    <SettingsHeading title="Advanced Settings" />
    <div className="settings-list anyblob-integration-settings">
      <SettingsRow className="native-accent-control settings-row accessibility-row">
        <span className="experiment-label-copy"><span>Enable AGENTS.md page</span><HelpTooltip label="Enable AGENTS.md page help" text={AGENTS_GUIDE_TOOLTIP} /></span>
        <Switch id="enable-agents-guide" className="native-accent-control settings-row compact-switch-row" inputAttributes={{ "aria-label": "Enable AGENTS.md page" }}
          label="Enable AGENTS.md page" checked={agentsGuide} disabled={draft.locked || !enabled}
          onChange={value => draftController.change({ agentsGuide: value })} />
      </SettingsRow>
    </div>
  </>;
}
