import React, { useEffect, useState, useSyncExternalStore } from "react";
import { IconButton, SettingsGroup, SettingsHeading, SettingsRow, SettingsSection, Switch } from "../shared/settings-controls.jsx";
import { SettingsDialog } from "../shared/settings-dialog.jsx";
import { useControllers } from "../state/controllers-context.jsx";

function GearIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>;
}

function GitHubIssuesProvider({ draft, draftController }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const provider = draft.providers.find(row => row.id === "github-issues") || { enabled: true, options: { hoverPopup: true } };
  const hoverPopup = provider.options?.hoverPopup !== false;
  return <>
    <div className="web-embeds-provider" data-provider="github-issues">
      <SettingsRow className="settings-row web-embeds-provider-heading" label="GitHub Issues"
        description="Issue cards with status, labels, milestone, and assignees for bookmarked GitHub issues.">
        <IconButton id="web-embeds-github-issues-settings" aria-label="GitHub Issues settings" title="GitHub Issues settings"
          disabled={draft.locked} onClick={() => setDialogOpen(true)}><GearIcon /></IconButton>
      </SettingsRow>
      <Switch id="web-embeds-github-issues-enabled" label="Enabled" className="native-accent-control settings-row"
        inputAttributes={{ "aria-label": "Enable GitHub Issues embeds" }}
        checked={provider.enabled !== false} disabled={draft.locked}
        onChange={enabled => draftController.changeProvider("github-issues", { enabled })} />
    </div>
    <SettingsDialog id="web-embeds-github-issues-dialog" title="GitHub Issues" open={dialogOpen} onClose={() => setDialogOpen(false)}
      className="web-embeds-provider-dialog">
      <div className="settings-list web-embeds-dialog-list">
        <Switch id="web-embeds-github-issues-hover" label="Display Hover pop-up" className="native-accent-control settings-row"
          inputAttributes={{ "aria-label": "Display Hover pop-up" }}
          checked={hoverPopup} disabled={draft.locked}
          onChange={checked => draftController.changeProvider("github-issues", { options: { hoverPopup: checked } })} />
      </div>
      <p className="input-hint web-embeds-dialog-hint">Shows labels, milestone, and assignees when hovering the info icon on an issue card.</p>
    </SettingsDialog>
  </>;
}

export function WebEmbedsIntegration() {
  const controllers = useControllers();
  const draftController = controllers.webEmbedsDraft;
  const draft = useSyncExternalStore(draftController.subscribe, draftController.getSnapshot, draftController.getSnapshot);
  const [status, setStatus] = useState("");

  useEffect(() => {
    let active = true;
    draftController.load().catch(error => {
      if (active) setStatus(String(error?.message || error));
    });
    return () => { active = false; };
  }, [draftController]);

  if (!draft.loaded) {
    return <p className="input-hint" role="status">{status || "Loading Web Embeds…"}</p>;
  }
  return <>
    <SettingsSection aria-labelledby="web-embeds-providers-heading">
      <SettingsHeading id="web-embeds-providers-heading" title="Providers"
        description="Themed previews for bookmarked links. A custom preview renders only when every field its layout needs is available; otherwise Anytype's standard bookmark stays and the reason is recorded in Logs." />
      <SettingsGroup className="settings-list web-embeds-provider-list">
        <GitHubIssuesProvider draft={draft} draftController={draftController} />
      </SettingsGroup>
    </SettingsSection>
    <p className="input-hint" role="status" id="web-embeds-status">{status}</p>
  </>;
}
