import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { clearStaleSaveStatus, normalizeIntegrationStatus } from "../anyblob-status.js";
import { IntegrationStatusCheck } from "../shared/integration-status-check.jsx";
import { Button, SettingsGroup, SettingsHeading, SettingsRow, SettingsSection, Switch } from "../shared/settings-controls.jsx";
import { SearchSelectPicker, SelectPicker } from "../shared/select-picker.jsx";
import { SettingsDialog } from "../shared/settings-dialog.jsx";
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
  const [installInfo, setInstallInfo] = useState(null);
  const refreshEpoch = useRef(0);

  const refresh = async () => {
    if (!api) return;
    const epoch = ++refreshEpoch.current;
    setIntegrationStatus(current => ({ ...current, connection: "connecting" }));
    try {
      const [integration, base, info] = await Promise.all([
        api.invoke("blob_pages_integration_status"),
        draftController.load(),
        api.invoke("blob_pages_install_info"),
      ]);
      if (epoch === refreshEpoch.current) {
        setIntegrationStatus(normalizeIntegrationStatus(integration, { enabled: base?.enabled === true }));
        setInstallInfo(info);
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
    if (!api || !draft.enabled || !draft.bookmarkEnabled) return;
    void draftController.loadSpaces?.();
  }, [api, draft.enabled, draft.bookmarkEnabled]);
  useEffect(() => {
    // Only nudge the installation guide when no browser has ever connected.
    // A browser that is simply closed must not re-open it every time.
    if (draft.enabled && integrationStatus.connection === "disconnected" && !integrationStatus.everConnected) setGuideOpen(true);
  }, [draft.enabled, integrationStatus.connection, integrationStatus.everConnected]);

  if (!api) return null;
  const reveal = browser => api.invoke("reveal_blob_pages_extension", { browser }).catch(error => setStatus(String(error.message || error)));
  return <>
    <SettingsSection aria-labelledby="blob-pages-general-heading">
      <SettingsHeading id="blob-pages-general-heading" title="General" helpDialogId="blob-pages-guide-dialog" onHelpClick={() => setGuideOpen(true)} />
      <SettingsGroup className="settings-list blob-pages-integration-settings">
      <Switch id="enable-blob-pages" label="Enable Blob-Pages" className="native-accent-control settings-row"
        checked={draft.enabled} disabled={draft.locked} onChange={enabled => draftController.change({ enabled })} />
      <IntegrationStatusCheck label="Blob Pages Status" status={integrationStatus.connection}
        version={integrationStatus.version} latestVersion={integrationStatus.latestVersion} />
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
    <SettingsDialog id="blob-pages-guide-dialog" title="Blob-Pages installation" open={guideOpen} onClose={() => setGuideOpen(false)}>
      <p>Browser extensions require explicit installation in your browser.</p>
      <h3>Chromium, Chrome, or Edge</h3>
      <ol>
        <li>Open <code>chrome://extensions</code>.</li>
        <li>Enable Developer mode.</li>
        <li>Choose “Load unpacked” and select <code>{installInfo?.chromiumPath || "the installed chromium extension folder"}</code>.</li>
      </ol>
      <Button onClick={() => reveal("chromium")}>Show Chromium extension folder</Button>
      <h3>Firefox</h3>
      <ol>
        <li>Open <code>about:debugging#/runtime/this-firefox</code>.</li>
        <li>Choose “Load Temporary Add-on”.</li>
        <li>Select <code>{installInfo?.firefoxManifestPath || "the installed Firefox manifest.json"}</code>.</li>
      </ol>
      <p>Temporary Firefox add-ons are removed when Firefox restarts. Permanent Firefox installation requires a Mozilla-signed package.</p>
      <Button onClick={() => reveal("firefox")}>Show Firefox extension folder</Button>
    </SettingsDialog>
  </>;
}
