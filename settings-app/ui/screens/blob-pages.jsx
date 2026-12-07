import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { clearStaleSaveStatus, normalizeIntegrationStatus } from "../anyblob-status.js";
import { IntegrationStatusCheck } from "../shared/integration-status-check.jsx";
import { Button, SettingsGroup, SettingsHeading, SettingsSection, Switch } from "../shared/settings-controls.jsx";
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
    if (draft.enabled && integrationStatus.connection === "disconnected") setGuideOpen(true);
  }, [draft.enabled, integrationStatus.connection]);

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
      <SettingsGroup className="settings-list blob-pages-sync-settings">
        <Switch id="sync-blob-pages-settings" label="Sync Settings" className="native-accent-control settings-row"
          checked={draft.syncSettings} disabled={draft.locked || !draft.enabled} onChange={syncSettings => draftController.change({ syncSettings })} />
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
