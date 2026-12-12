import React, { useEffect, useState, useSyncExternalStore } from "react";
import { IconButton, SettingsHeading, SettingsRow, SettingsSection, Switch } from "../shared/settings-controls.jsx";
import { Counter } from "../shared/counter.jsx";
import { HelpTooltip } from "../shared/help-tooltip.jsx";
import { ListView, ListViewCustomRow } from "../shared/list-view.jsx";
import { SelectPicker, SelectorOptionIcon } from "../shared/select-picker.jsx";
import { MarkdownView } from "./documentation.jsx";
import guide from "./web-embeds-guide.md?raw";
import { SettingsDialog } from "../shared/settings-dialog.jsx";
import { liquidGlassControlsEnabled } from "../shared/liquid-glass-adaptive.jsx";
import { useControllers } from "../state/controllers-context.jsx";

function GearIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>;
}

const providers = {
  "github-issues": {
    title: "GitHub Issues", hover: true,
    icon: <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="10" cy="10" r="2" />
    </svg>,
  },
  "github-commits": { title: "GitHub Commits", icon: { name: "git-commit" } },
  "github-pull-requests": { title: "GitHub Pull Requests", icon: { name: "git-pull-request" }, hover: true },
  "github-repositories": { title: "GitHub Repositories", icon: { name: "logo-github" } },
  "youtube-videos": { title: "YouTube Videos", icon: { name: "logo-youtube" }, video: true },
  "bluesky-posts": {
    title: "Bluesky Posts", social: true,
    icon: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 11C10.8 8.5 7.4 4 4.3 2.4 1.5 1 .6 2.2.7 4.8c.1 2.7.7 6.5 1.8 7.4 1.1.9 3 1.1 5 .8-4.9 1-5.8 3.2-3.1 6.1 4.2 4.5 6.2 1.6 7.6-2.1 1.4 3.7 3.4 6.6 7.6 2.1 2.7-2.9 1.8-5.1-3.1-6.1 2 .3 3.9.1 5-.8 1.1-.9 1.7-4.7 1.8-7.4.1-2.6-.8-3.8-3.6-2.4C16.6 4 13.2 8.5 12 11Z" />
    </svg>,
  },
  "x-posts": {
    title: "X Posts", social: true,
    icon: <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M9.333 6.929L14.546 1H13.31L8.783 6.147 5.169 1H1l5.466 7.783L1 15h1.235l4.779-5.436L10.83 15H15L9.333 6.929zM7.641 8.852l-.554-.776L2.68 1.911h1.898l3.557 4.977.552.776 4.623 6.47h-1.897L7.641 8.851z" />
    </svg>,
  },
  "custom-websites": { title: "Custom Websites", icon: { name: "globe" }, custom: true },
};

const filters = [
  { value: "dontRender", label: "Don't Render" },
  { value: "blur", label: "Blur Attachments & Censor Words" },
  { value: "none", label: "No Filter" },
];

export function WebEmbedsGuide() {
  const [open, setOpen] = useState(false);
  return <>
    <HelpTooltip label="Custom website embed guide" text="Learn how to add a custom embed to your website."
      size="large" variant="dev-info" dialogId="web-embeds-guide" onClick={() => setOpen(true)} />
    <SettingsDialog id="web-embeds-guide" title="Custom website embed guide" open={open}
      onClose={() => setOpen(false)} className="release-notes-dialog">
      {open && <MarkdownView markdown={guide} className="release-notes-content markdown-content" />}
    </SettingsDialog>
  </>;
}

function ProviderSettings({ setOpen, ...props }) {
  const Sheet = liquidGlassControlsEnabled() && window.__BLOBUI_LIQUID_COMPONENTS__?.GlisseSheet;
  return Sheet
    ? <Sheet {...props} closeButton onOpenChange={setOpen} />
    : <SettingsDialog {...props} onClose={() => setOpen(false)} />;
}

function ProviderRow({ provider, locked, apiAvailable, onChange }) {
  const [open, setOpen] = useState(false);
  const { id, enabled, options } = provider;
  const { title, icon, hover, video, custom, social } = providers[id];
  const prefix = `web-embeds-${id}`;
  const hasOptions = hover || video || custom || social;
  const unavailable = custom && !apiAvailable;
  const attachmentLabel = custom ? "Limit Attachments" : "Attachments";
  const update = patch => onChange(id, { options: patch });
  return <ListViewCustomRow className="web-embeds-provider">
    <div className="web-embeds-provider-heading">
      <span className="catalog-list-icon" aria-hidden="true"><SelectorOptionIcon icon={icon} /></span>
      <span className="formula-view-name">{title}</span>
      {custom && <HelpTooltip label="Custom Websites privacy" variant="warning"
        text="Requires an enabled Anytype API v2 key. BlobUI visits bookmarked public HTTPS URLs to check for custom embeds. Sites receive the requested URL, including its query, and your IP address." />}
      {hasOptions && <IconButton id={`${prefix}-settings`} aria-label={`${title} settings`} title={`${title} settings`}
        aria-haspopup="dialog" aria-controls={`${prefix}-dialog`} disabled={locked} onClick={() => setOpen(true)}><GearIcon /></IconButton>}
    </div>
    <Switch id={`${prefix}-enabled`} label="Enabled" className="native-accent-control web-embeds-enabled"
      inputAttributes={{ "aria-label": `Enable ${title} embeds`, "aria-describedby": unavailable ? "web-embeds-key-hint" : undefined }}
      checked={enabled && !unavailable} disabled={locked || unavailable}
      onChange={next => onChange(id, { enabled: next })} />
    {unavailable && <p className="input-hint" id="web-embeds-key-hint">Enable an Anytype API v2 key in Advanced Settings to use custom websites.</p>}
    {hasOptions && <ProviderSettings id={`${prefix}-dialog`} title={`${title} Settings`} open={open}
      setOpen={setOpen} className="web-embeds-provider-dialog">
      {hover && <Switch id={`${prefix}-hover`} label="Display Hover pop-up" disabled={locked}
        checked={options.hoverPopup !== false} onChange={hoverPopup => update({ hoverPopup })} />}
      {video && <Switch id={`${prefix}-simplified`} label="Simplified" disabled={locked}
        checked={!options.showCounts} onChange={simplified => update({ showCounts: !simplified })} />}
      {(social || custom) && <SettingsRow label={attachmentLabel} className="kanban-setting-row">
        <Counter label={attachmentLabel} min={0} max={3} defaultValue={1} step={1} value={options.attachmentLimit}
          disabled={locked} onChange={attachmentLimit => update({ attachmentLimit })} />
      </SettingsRow>}
      {social && <SettingsRow label="NSFW Filter" className="kanban-setting-row">
        <SelectPicker label="NSFW Filter" options={filters} value={options.nsfwFilter || "dontRender"}
          disabled={locked} inactive={!open} onChange={nsfwFilter => update({ nsfwFilter })} />
      </SettingsRow>}
    </ProviderSettings>}
  </ListViewCustomRow>;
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
  const items = draft.providers.filter(provider => Object.hasOwn(providers, provider.id));
  return <SettingsSection aria-labelledby="web-embeds-providers-heading">
    <SettingsHeading id="web-embeds-providers-heading" title="Providers"
      help="Themed previews for bookmarked links. If required data is missing, Anytype keeps the standard bookmark. Enable Advanced Logs to see warnings for custom websites." />
    <ListView sections={[{ id: "providers", items }]} emptyMessage="No providers available."
      renderItem={provider => <ProviderRow key={provider.id} provider={provider} locked={draft.locked}
        apiAvailable={draft.apiAvailable} onChange={draftController.changeProvider} />} />
  </SettingsSection>;
}
