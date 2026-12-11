import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { clearStaleSaveStatus, normalizeIntegrationStatus } from "../anyblob-status.js";
import { IntegrationStatusCheck } from "../shared/integration-status-check.jsx";
import { SettingsGroup, SettingsHeading, SettingsRow, SettingsSection, Switch } from "../shared/settings-controls.jsx";
import { SearchSelectPicker, SelectPicker } from "../shared/select-picker.jsx";
import { SettingsDialog } from "../shared/settings-dialog.jsx";
import { loadMarkdownFile, MarkdownView } from "./documentation.jsx";
import { useControllers } from "../state/controllers-context.jsx";

export function BlobPagesIntegration() {
  const controllers = useControllers();
  const page = controllers.codex;
  const draftController = controllers.blobPagesDraft;
  const api = useSyncExternalStore(page.subscribe, page.getSnapshot, page.getSnapshot);
  const draft = useSyncExternalStore(draftController.subscribe, draftController.getSnapshot, draftController.getSnapshot);
  const [status, setStatus] = useState("");
  const [integrationStatus, setIntegrationStatus] = useState({ version: null, latestVersion: null, connection: "connecting" });
  const [guideOpen, setGuideOpen] = useState(false);
  const [guide, setGuide] = useState(null);
  const [guideError, setGuideError] = useState(false);
  const refreshEpoch = useRef(0);
  const statusPollInFlight = useRef(false);

  useEffect(() => {
    if (!guideOpen || guide) return undefined;
    let active = true;
    loadMarkdownFile("./blob-pages-guide.md")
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
        api.invoke("blob_pages_integration_status"),
        draftController.load(),
      ]);
      if (epoch === refreshEpoch.current) {
        setIntegrationStatus(normalizeIntegrationStatus(integration, { enabled: base?.enabled === true }));
        setStatus(clearStaleSaveStatus);
      }
    } catch (error) {
      if (epoch === refreshEpoch.current) {
        setIntegrationStatus({ version: null, latestVersion: null, connection: "disconnected" });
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
    if (!api || !draft.enabled) return undefined;
    let active = true;
    const poll = async () => {
      if (statusPollInFlight.current || document.hidden) return;
      const epoch = refreshEpoch.current;
      statusPollInFlight.current = true;
      try {
        const integration = await api.invoke("blob_pages_integration_status", { statusOnly: true });
        if (active && epoch === refreshEpoch.current) setIntegrationStatus(normalizeIntegrationStatus(integration, { enabled: true }));
      } catch {
        // Manual reload reports errors; a transient polling failure must not change the displayed version.
      } finally {
        statusPollInFlight.current = false;
      }
    };
    const timer = window.setInterval(poll, 5000);
    window.addEventListener("focus", poll);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [api, draft.enabled]);
  useEffect(() => {
    if (!api || !draft.enabled || !draft.bookmarkEnabled) return;
    void draftController.loadSpaces?.();
  }, [api, draft.enabled, draft.bookmarkEnabled]);
  useEffect(() => {
    // Only nudge the installation guide when no browser has ever connected.
    // A browser that is simply closed must not re-open it every time.
    if (draft.enabled && integrationStatus.connection === "disconnected" && !integrationStatus.everConnected) setGuideOpen(true);
  }, [draft.enabled, integrationStatus.connection, integrationStatus.everConnected]);

  if (!api) return null;
  return <>
    <SettingsSection aria-labelledby="blob-pages-general-heading">
      <SettingsHeading id="blob-pages-general-heading" title="General" helpDialogId="blob-pages-guide-dialog"
        onHelpClick={() => { setGuideError(false); setGuideOpen(true); }} />
      <SettingsGroup className="settings-list blob-pages-integration-settings">
      <Switch id="enable-blob-pages" label="Enable Blob-Pages" className="native-accent-control settings-row"
        checked={draft.enabled} disabled={draft.locked} onChange={enabled => draftController.change({ enabled })} />
      <IntegrationStatusCheck label="Blob Pages Status" status={integrationStatus.connection}
        version={integrationStatus.version} latestVersion={integrationStatus.latestVersion} showUnknownVersion
        updateHelpText="A newer extension is bundled with this BlobUI build. Update or reload Blob-Pages in your browser." />
      </SettingsGroup>
    </SettingsSection>
    <SettingsSection aria-labelledby="blob-pages-bookmark-heading">
      <SettingsHeading id="blob-pages-bookmark-heading" title="Bookmark" />
      <SettingsGroup className="settings-list blob-pages-bookmark-settings">
        <Switch id="enable-bookmark-sync" label="Enable bookmark syncing" className="native-accent-control settings-row"
          checked={draft.bookmarkEnabled} disabled={draft.locked || !draft.enabled}
          onChange={bookmarkEnabled => draftController.change({ bookmarkEnabled })} />
        <SettingsRow className="native-accent-control settings-row" label="Syncing Way">
          <SelectPicker id="bookmark-sync-direction" label="Syncing Way" value={draft.bookmarkDirection}
            disabled={draft.locked || !draft.enabled || !draft.bookmarkEnabled}
            options={[
              { value: "both", label: "Both Way" },
              { value: "browserToAnytype", label: "Browser to Anytype" },
              { value: "anytypeToBrowser", label: "Anytype to Browser" },
            ]}
            onChange={bookmarkDirection => draftController.change({ bookmarkDirection })} fixed />
        </SettingsRow>
        <SettingsRow className="native-accent-control settings-row" label="Default Space">
          <SearchSelectPicker id="bookmark-sync-space" label="Default Space" value={draft.bookmarkSpaceId}
            disabled={draft.locked || !draft.enabled || !draft.bookmarkEnabled || !draft.bookmarkSpaces.length}
            options={(draft.bookmarkSpaceId && !draft.bookmarkSpaces.some(space => space.id === draft.bookmarkSpaceId)
              ? [{ id: draft.bookmarkSpaceId, name: "Selected space" }, ...draft.bookmarkSpaces]
              : draft.bookmarkSpaces).map(space => ({ value: space.id, label: space.name || "Untitled space" }))}
            caption={draft.bookmarkSpaces.find(space => space.id === draft.bookmarkSpaceId)?.name || (draft.bookmarkSpaceId ? "Selected space" : "")}
            placeholder="Search spaces" emptyMessage={draft.bookmarkSpacesError ? "Spaces could not be loaded." : "No spaces with bookmarks found."}
            rootClassName="bookmark-space-picker" menuClassName="bookmark-space-picker-menu"
            onChange={bookmarkSpaceId => draftController.change({ bookmarkSpaceId })} />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
    <p className="input-hint" role="status" id="blob-pages-integration-status">{status}</p>
    <SettingsDialog id="blob-pages-guide-dialog" title="Blob-Pages installation" open={guideOpen}
      onClose={() => setGuideOpen(false)} className="release-notes-dialog">
      {guide ? <MarkdownView {...guide} className="release-notes-content markdown-content" />
        : <p role="status">{guideError ? "Could not load the Blob-Pages installation guide." : "Loading the installation guide…"}</p>}
    </SettingsDialog>
  </>;
}
