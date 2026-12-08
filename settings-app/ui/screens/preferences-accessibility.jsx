import React, { useEffect, useState } from "react";
import { KanbanCalculationsScreen } from "./kanban-calculations.jsx";
import { SelectPicker } from "../shared/select-picker.jsx";
import {
  Button,
  SettingsGroup,
  SettingsHeading,
  SettingsRow,
  SettingsSection,
  Switch,
  TextField,
} from "../shared/settings-controls.jsx";
import { Tabs } from "../shared/tabs.jsx";
import { HelpTooltip } from "../shared/help-tooltip.jsx";
import { AdaptiveButton, AdaptiveInputControl, AdaptiveSliderControl } from "../shared/liquid-glass-adaptive.jsx";
import { SettingsDialog } from "../shared/settings-dialog.jsx";
import { CalendarColors } from "./calendar-colors.jsx";
import { loadMarkdownFile, MarkdownView } from "./documentation.jsx";

export const preferenceLabels = ["Colors", "Font", "Space Banner"];

function tabItems(prefix, labels) {
  return labels.map((title, index) => ({
    title, tabId: `${prefix}-tab-${index}`, panelId: `${prefix}-panel-${index}`,
  }));
}

const preferenceTabs = tabItems("preference", preferenceLabels);
const calendarTabs = tabItems("calendar-events", ["Appearance", "Color by property"]);
const kanbanTabs = tabItems("kanban-views", ["Appearance", "Kanban Calculations"]);
const LEGACY_CALENDAR_COLORS_TOOLTIP = "This features is deprecated and will be removed sometime in the future, use color by property instead.";

function hasValue(values, key) {
  return Object.prototype.hasOwnProperty.call(values, key);
}

function settingSwitch(values, onChange, id, label, className, description, inputAttributes, disabled = false) {
  const props = {
    id,
    label,
    className,
    description,
    inputAttributes,
    onChange: onChange && ((value, event) => onChange(id, value, event)),
  };
  if (hasValue(values, id)) {
    if (onChange) {
      const { defaultChecked, ...attributes } = inputAttributes || {};
      props.inputAttributes = attributes;
      props.checked = values[id];
    }
    else props.inputAttributes = { ...inputAttributes, defaultChecked: values[id] };
  }
  if (inputAttributes && "disabled" in inputAttributes) props.disabled = Boolean(inputAttributes.disabled);
  if (disabled) props.disabled = true;
  return <Switch {...props} />;
}

function ColorPlane({ id = "color-plane", cursorId = "color-cursor", saturationId = "accent-saturation", brightnessId = "accent-brightness", label = "Color saturation and brightness", disabled = false }) {
  return <div className="color-plane" id={id} role="group" aria-label={label} aria-disabled={disabled}>
    <span className="color-cursor" id={cursorId} aria-hidden="true" />
    <input className="sr-only" id={saturationId} type="range" min="0" max="100" defaultValue="64" aria-label="Color saturation" />
    <input className="sr-only" id={brightnessId} type="range" min="0" max="100" defaultValue="87" aria-label="Color brightness" />
  </div>;
}

const basedThemeOptions = [
  { value: "auto", label: "Auto" },
  { value: "light", label: "Light Mode" },
  { value: "dark", label: "Dark Mode" },
  { value: "inherit", label: "Don't Override" },
];

function CustomThemes({ values, onChange, themes = [], disabled = false }) {
  const [guideOpen, setGuideOpen] = useState(false);
  const [guide, setGuide] = useState(null);
  const [guideError, setGuideError] = useState(false);
  const customThemesEnabled = values["enable-custom-themes"] === true;
  const themeControlsDisabled = disabled || !customThemesEnabled;
  const selectedTheme = values["custom-theme"] || "";
  const hasSelectedTheme = !selectedTheme || themes.some(theme => theme.id === selectedTheme);
  const options = [
    { value: "", label: "None" },
    ...themes.map(theme => ({ value: theme.id, label: theme.name })),
    ...(!hasSelectedTheme ? [{ value: selectedTheme, label: `Missing theme (${selectedTheme})` }] : []),
  ];
  const inputValue = (id, fallback) => {
    if (!Object.prototype.hasOwnProperty.call(values, id)) return fallback;
    return { ...fallback, value: values[id], onChange: event => onChange?.(id, event.currentTarget.value, event) };
  };

  useEffect(() => {
    if (!guideOpen || guide) return undefined;
    let active = true;
    loadMarkdownFile("./custom-themes-guide.md")
      .then(result => { if (active) setGuide(result); })
      .catch(() => { if (active) setGuideError(true); });
    return () => { active = false; };
  }, [guideOpen, guide]);

  return <SettingsSection className="settings-group custom-themes-group" aria-labelledby="custom-themes-heading">
    <SettingsHeading id="custom-themes-heading" title="Custom Themes" helpVariant="dev-info" helpDialogId="custom-themes-guide-dialog"
      onHelpClick={() => { setGuideError(false); setGuideOpen(true); }} />
    <SettingsGroup className="settings-list custom-theme-list">
      <Switch id="enable-custom-themes" label="Enable Custom Themes" className="kanban-setting-row native-accent-control settings-row"
        checked={customThemesEnabled} disabled={disabled} onChange={checked => onChange?.("enable-custom-themes", checked)} />
      <SettingsRow className="kanban-setting-row custom-theme-select-row" label="Based Theme">
        <SelectPicker id="based-theme" rootId="based-theme-select" menuId="based-theme-options"
          label="Based Theme" value={values["based-theme"] || "auto"} options={basedThemeOptions} disabled={themeControlsDisabled}
          onChange={value => onChange?.("based-theme", value)} fixed />
      </SettingsRow>
      <SettingsRow className="kanban-setting-row custom-theme-select-row" label="Preset Themes">
        <SelectPicker id="custom-theme" rootId="custom-theme-select" menuId="custom-theme-options"
          label="Preset Themes" value={selectedTheme} options={options} disabled={themeControlsDisabled}
          emptyMessage="No theme files were found." onChange={value => onChange?.("custom-theme", value)} fixed />
      </SettingsRow>
      <div className="custom-theme-color-row" aria-disabled={themeControlsDisabled}>
        <div className="kanban-setting-copy"><span className="kanban-setting-title">Main color</span></div>
        <div id="theme-color-editor" className="color-editor custom-theme-color-editor">
          <ColorPlane id="theme-color-plane" cursorId="theme-color-cursor" saturationId="theme-color-saturation" brightnessId="theme-color-brightness" label="Theme color saturation and brightness" disabled={themeControlsDisabled} />
          <div className="color-controls">
            <label className="hue-field" htmlFor="theme-color-hue">Hue</label>
            <AdaptiveSliderControl id="theme-color-hue" className="hue-slider" min="0" max="359" defaultValue="12" aria-label="Theme color hue" />
            <label className="color-value-label" htmlFor="theme-color-value">Hex color</label>
            <div className="color-value-row">
              <span id="theme-color-swatch" className="accent-swatch" aria-hidden="true" />
              <AdaptiveInputControl id="theme-color-value" className="color-text-input" type="text" spellCheck="false" autoComplete="off"
                aria-describedby="theme-color-error" {...inputValue("theme-color-value", {})} />
            </div>
          </div>
        </div>
        <p className="field-error" id="theme-color-error" aria-live="polite" />
      </div>
    </SettingsGroup>
    <SettingsDialog id="custom-themes-guide-dialog" title="Custom themes guide" open={guideOpen}
      onClose={() => setGuideOpen(false)} className="release-notes-dialog">
      {guide ? <MarkdownView {...guide} className="release-notes-content markdown-content" />
        : <p role="status">{guideError ? "Could not load the custom themes guide." : "Loading the custom themes guide…"}</p>}
    </SettingsDialog>
  </SettingsSection>;
}

const boardLayouts = [
  { value: "default", label: "Default" },
  { value: "balanced", label: "Balanced" },
  { value: "compact", label: "Compact" },
];
const formulaLayouts = [
  { value: "balanced", label: "Balanced" },
  { value: "spacious", label: "Spacious" },
];

function SpaceBannerPreview() {
  return <div className="space-sidebar-preview" inert role="img" aria-label="Static preview of the Anytype sidebar with a space banner">
    <div className="space-preview-banner">
      <img id="space-preview-image" className="space-preview-image" alt="" />
      <div className="space-preview-shade" aria-hidden="true" />
      <span className="space-preview-logo" aria-hidden="true"><svg viewBox="0 0 78 78"><defs><linearGradient id="space-mascot" x2="0" y2="1"><stop stopColor="#8494ed" /><stop offset="1" stopColor="#b34cdb" /></linearGradient></defs><rect width="78" height="78" rx="20" fill="url(#space-mascot)" /><g fill="#ded4ff"><circle cx="20" cy="23" r="9.5" /><circle cx="58" cy="23" r="9.5" /></g><path d="M20 46c0 24 38 24 38 0" fill="none" stroke="#ded4ff" strokeWidth="15" strokeLinecap="round" /></svg></span>
    </div>
    <div className="space-preview-content">
      <div className="space-preview-heading"><span className="space-preview-name">Space</span></div>
      <div className="space-preview-widgets" aria-hidden="true">
        <div className="space-preview-row"><span className="space-preview-widget-icon space-preview-home-icon"><svg viewBox="0 0 24 24"><path d="m2 11 10-8 4 3.2V3h3v5.6l3 2.4-1.8 2.2L12 6.6l-8.2 6.6zM5 12l7-5.5 7 5.5v9h-5v-6h-4v6H5z" /></svg></span><span>Homepage</span></div>
        <div className="space-preview-row"><span className="space-preview-widget-icon">🔑</span><span>Private</span></div>
        <div className="space-preview-row"><span className="space-preview-widget-icon">💼</span><span>Work</span></div>
      </div>
    </div>
  </div>;
}

export function Preferences({ values = {}, onChange, selectedTab, onSelectTab, customThemes = [], customThemeDisabled = false, settingsControlsDisabled = false, bannerControls = {}, bannerActions = {} }) {
  const inputValue = (id, fallbackProps) => {
    if (!hasValue(values, id)) return fallbackProps;
    if (onChange) return { ...fallbackProps, value: values[id], onChange: event => onChange(id, event.currentTarget.value, event) };
    return { ...fallbackProps, defaultValue: values[id] };
  };

  return <Tabs label="Preferences" className="advanced-tabs preference-tabs" items={preferenceTabs}
    selected={selectedTab} onSelect={onSelectTab} useChildPanels>
    <SettingsSection className="settings-group accent-group" aria-labelledby="accent-heading">
      <SettingsHeading id="accent-heading" title="Accent Color" description="Choose a color for highlights and active controls." />
      <SettingsGroup>
        {settingSwitch(values, onChange, "include-selections", "Include selections", undefined, {
          id: "include-selections-help",
          text: "Use the accent color for text, table and block selections, selected choices, and focus indicators.",
        }, undefined, settingsControlsDisabled)}
        {settingSwitch(values, onChange, "native-accent", "Anytype Accent Color", undefined, undefined, undefined, settingsControlsDisabled)}
        <div className="color-editor" id="color-editor">
          <ColorPlane />
          <div className="color-controls">
            <label className="hue-field" htmlFor="accent-hue">Hue</label>
            <AdaptiveSliderControl id="accent-hue" className="hue-slider" min="0" max="359" defaultValue="300" aria-label="Color hue" />
            <label className="color-value-label" htmlFor="accent-value">Hex or CSS color</label>
            <div className="color-value-row">
              <span id="accent-swatch" className="accent-swatch" aria-hidden="true" />
              <AdaptiveInputControl id="accent-value" className="color-text-input" type="text" spellCheck="false" autoComplete="off" aria-describedby="accent-error" {...inputValue("accent-value", {})} />
            </div>
          </div>
        </div>
      </SettingsGroup>
      <p className="field-error" id="accent-error" aria-live="polite" />
      <CustomThemes values={values} onChange={onChange} themes={customThemes} disabled={customThemeDisabled} />
    </SettingsSection>

    <SettingsSection className="settings-group typography-group" aria-labelledby="typography-heading">
      <SettingsHeading id="typography-heading" title="Font" description="Use the same fonts as your Anytype workspace." />
      <SettingsGroup className="font-fields">
        <TextField label="Interface font" inputAttributes={inputValue("font-family", { id: "font-family", type: "text", maxLength: 80, autoComplete: "off", spellCheck: false, placeholder: "Inter" })} />
        <TextField label="Code font" inputAttributes={inputValue("code-font-family", { id: "code-font-family", type: "text", maxLength: 80, autoComplete: "off", spellCheck: false, placeholder: "Consolas" })} />
      </SettingsGroup>
      <p className="field-error" id="font-error" aria-live="polite" />
    </SettingsSection>

    <SettingsSection className="settings-group space-banner-group" aria-labelledby="space-banner-heading">
      <SettingsHeading id="space-banner-heading" title="Space Banner" description="Choose an image to show at the top of your Anytype sidebar." />
      <div className="space-banner-controls">
        <div className="space-banner-actions">
          <AdaptiveButton id="choose-banner-image" className="banner-image-button" disabled={Boolean(bannerControls.disabled)} onClick={() => bannerActions.onChoose?.()}>{bannerControls.chooseLabel || "Choose image"}</AdaptiveButton>
          <AdaptiveButton id="reset-banner-image" className="banner-reset-button" hidden={!bannerControls.resetVisible} disabled={Boolean(bannerControls.disabled)} onClick={() => bannerActions.onReset?.()}>Use default</AdaptiveButton>
          <input id="banner-image-input" className="sr-only" type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" aria-label="Choose a space banner image" />
        </div>
        <p id="banner-error" className="field-error" role="alert" aria-live="polite" />
        <SpaceBannerPreview />
        <p id="banner-image-status" className="space-banner-status" role="status" aria-live="polite" />
      </div>
    </SettingsSection>
  </Tabs>;
}

export function CalendarEvents({ values = {}, onChange, selectedTab, onSelectTab, controller, settingsControlsDisabled = false, calendarColorsDisabled = true }) {
  return <Tabs label="Calendar Events" className="advanced-tabs" items={calendarTabs}
    selected={selectedTab} onSelect={onSelectTab} useChildPanels>
    <SettingsSection aria-labelledby="calendar-general-heading">
      <SettingsHeading id="calendar-general-heading" title="General" />
      <SettingsGroup>
        <SettingsRow className="native-accent-control settings-row accessibility-row">
          <span className="experiment-label-copy"><span>Calendar Colors</span><HelpTooltip variant="warning" label="Calendar Colors deprecation warning" title="Calendar Colors" text={LEGACY_CALENDAR_COLORS_TOOLTIP} /></span>
          {settingSwitch(values, onChange, "calendar-colors-enabled", "Calendar Colors", "native-accent-control settings-row compact-switch-row", undefined, {
            defaultChecked: true, "aria-label": "Calendar Colors", "aria-describedby": "calendar-colors-help",
          }, calendarColorsDisabled)}
        </SettingsRow>
      </SettingsGroup>
      <p id="calendar-colors-help" className="kanban-collapse-help" role="status" aria-live="polite" hidden />
    </SettingsSection>
    <SettingsSection aria-label="Color by property">
      <CalendarColors controller={controller} />
    </SettingsSection>
  </Tabs>;
}

export function KanbanViews({ values = {}, onChange, selectedTab, onSelectTab, kanbanStyle = "default",
  onKanbanStyleChange, kanbanStyleDisabled, formulaController, settingsControlsDisabled = false,
}) {
  const [formula, setFormula] = useState(() => formulaController?.getSnapshot());
  const [guideOpen, setGuideOpen] = useState(false);
  const [guide, setGuide] = useState(null);
  const [guideError, setGuideError] = useState(false);
  useEffect(() => formulaController?.subscribe(setFormula), [formulaController]);
  useEffect(() => {
    if (!guideOpen || guide) return undefined;
    let active = true;
    loadMarkdownFile("./kanban-calc-guide.md")
      .then(result => { if (active) setGuide(result); })
      .catch(() => { if (active) setGuideError(true); });
    return () => { active = false; };
  }, [guideOpen, guide]);

  return <Tabs label="Kanban Views" className="advanced-tabs" items={kanbanTabs}
    selected={selectedTab} onSelect={onSelectTab} useChildPanels>
    <SettingsSection aria-labelledby="kanban-general-heading">
      <SettingsHeading id="kanban-general-heading" title="General" />
      <SettingsGroup className="settings-list kanban-settings-list">
        <div className="kanban-setting-row kanban-style-row">
          <div className="kanban-setting-copy"><span className="kanban-setting-title">Board layout</span><span id="kanban-style-help" className="kanban-setting-description settings-row-description">Choose the spacing used on inline and full-page boards.</span></div>
          <SelectPicker id="kanban-view-style" rootId="kanban-select" menuId="kanban-style-options"
            label="Board layout" labelId="kanban-style-label" valueId="kanban-style-value" descriptionId="kanban-style-help"
            options={boardLayouts} value={kanbanStyle} disabled={kanbanStyleDisabled} onChange={onKanbanStyleChange} />
        </div>
        <div className="kanban-setting-row formula-display-row">
          <div className="kanban-setting-copy"><span className="kanban-setting-title">Display formulas</span><span id="formula-display-help" className="kanban-setting-description settings-row-description">Choose where category calculation results appear.</span></div>
          <SelectPicker id="formula-display" rootId="formula-display-select" menuId="formula-display-options"
            label="Display formulas" labelId="formula-display-label" valueId="formula-display-value" descriptionId="formula-display-help"
            options={formulaLayouts} value={formula?.display ?? "balanced"} disabled={formula?.locked}
            onChange={value => formulaController?.setDisplay(value)} />
        </div>
        {settingSwitch(values, onChange, "collapsed-categories", "Collapsed Categories", "native-accent-control settings-row kanban-setting-row", undefined, { "aria-describedby": "kanban-collapse-help" }, settingsControlsDisabled)}
      </SettingsGroup>
      <p id="kanban-collapse-help" className="kanban-collapse-help">Show category headers; cards appear on hover or keyboard focus. Touch devices keep cards visible.</p>
    </SettingsSection>
    <SettingsSection className="settings-group kanban-calculations-page" aria-label="Kanban Calculations">
      <SettingsHeading title="Kanban calculations" helpDialogId="kanban-calc-guide-dialog"
        onHelpClick={() => { setGuideError(false); setGuideOpen(true); }} />
      <KanbanCalculationsScreen controller={formulaController} />
      <SettingsDialog id="kanban-calc-guide-dialog" title="Kanban calculation guide" open={guideOpen}
        onClose={() => setGuideOpen(false)} className="release-notes-dialog">
        {guide ? <MarkdownView {...guide} className="release-notes-content markdown-content" />
          : <p role="status">{guideError ? "Could not load the Kanban calculation guide." : "Loading the calculation guide…"}</p>}
      </SettingsDialog>
    </SettingsSection>
  </Tabs>;
}

export function Accessibility({ values = {}, onChange, settingsControlsDisabled = false }) {
  return <>
    <SettingsSection aria-labelledby="reduced-motion-heading">
      <SettingsHeading id="reduced-motion-heading" title="Reduced Motion" description="Stops BlobUI’s animated text effects to reduce motion." />
      <SettingsGroup>
        {settingSwitch(values, onChange, "reduced-motion", "Reduced Motion", "native-accent-control settings-row accessibility-row", undefined, undefined, settingsControlsDisabled)}
      </SettingsGroup>
    </SettingsSection>
    <SettingsSection aria-labelledby="hover-effects-heading">
      <SettingsHeading id="hover-effects-heading" title="Hover Effects" description="Choose which hover previews appear in Anytype." />
      <SettingsGroup>
        {settingSwitch(values, onChange, "tab-hover-effect", "Tab hover effect", "native-accent-control settings-row accessibility-row", undefined, undefined, settingsControlsDisabled)}
        {settingSwitch(values, onChange, "link-hover-effect", "Links hover effect", "native-accent-control settings-row accessibility-row", undefined, undefined, settingsControlsDisabled)}
        {settingSwitch(values, onChange, "object-mention-hover-effect", "Object mention hover effect", "native-accent-control settings-row accessibility-row", undefined, undefined, settingsControlsDisabled)}
      </SettingsGroup>
      <p className="accessibility-note">BlobUI’s <code>blob://</code> links never show hover previews.</p>
    </SettingsSection>
  </>;
}
