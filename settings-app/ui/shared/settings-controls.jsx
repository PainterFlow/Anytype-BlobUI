import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HelpTooltip } from "./help-tooltip.jsx";
import { AdaptiveButton, AdaptiveInputControl, AdaptiveSwitchControl, liquidGlassControlsEnabled } from "./liquid-glass-adaptive.jsx";

export function Button({ type = "button", variant, className, children, ...attributes }) {
  const classes = [variant && `button-${variant}`, className].filter(Boolean).join(" ");
  return <button type={type} className={classes || undefined} {...attributes}>{children}</button>;
}

export function Checkbox({ id, shape = "round", className, ...attributes }) {
  const GlassCheckbox = liquidGlassControlsEnabled() && window.__BLOBUI_LIQUID_COMPONENTS__?.LiquidGlassCheckbox;
  const classes = ["checkbox-input", `checkbox-${shape}`, className].filter(Boolean).join(" ");
  if (GlassCheckbox) return <GlassCheckbox id={id} className={classes} {...attributes} />;
  return <input id={id} type="checkbox" className={classes} {...attributes} />;
}

export function IconButton({ className = "neutral-icon-button", ...props }) {
  return <Button className={className} {...props} />;
}

export function CopyIcon() {
  return <svg className="copy-icon" viewBox="0 0 20 20" aria-hidden="true">
    <rect x="7" y="7" width="10" height="10" rx="2" />
    <path d="M12 4V3H3v9h1" />
  </svg>;
}

export function CopySuccessIcon() {
  return <svg className="copy-success-icon" viewBox="0 0 20 20" aria-hidden="true">
    <path d="m4 10 4 4 8-8" />
  </svg>;
}

export function DeleteIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 4.5h9.5v11H8L3.5 10 8 4.5Z" /><path d="m11 8 4 4m0-4-4 4" />
  </svg>;
}

export function SettingsSection({ className = "settings-group", children, ...attributes }) {
  return <section className={className} {...attributes}>{children}</section>;
}

export function SettingsHeading({ id, title, description, help, onHelpClick, helpDialogId }) {
  const hostRef = useRef(null);
  const liquidGlass = liquidGlassControlsEnabled();
  const [toolbarSlot, setToolbarSlot] = useState(null);
  const [inVisiblePanel, setInVisiblePanel] = useState(false);

  useLayoutEffect(() => {
    if (!liquidGlass) {
      setToolbarSlot(null);
      setInVisiblePanel(false);
      return undefined;
    }
    const host = hostRef.current;
    if (!host) return undefined;
    const update = () => {
      setToolbarSlot(document.getElementById("liquid-toolbar-page-slot"));
      setInVisiblePanel(!host.closest("[hidden]"));
    };
    update();
    const observer = typeof MutationObserver === "function" ? new MutationObserver(update) : null;
    let ancestor = host.parentElement;
    while (ancestor && observer) {
      observer.observe(ancestor, { attributes: true, attributeFilter: ["hidden"] });
      ancestor = ancestor.parentElement;
    }
    return () => observer?.disconnect();
  });

  const helpControl = (help || onHelpClick) && <HelpTooltip label={`${title} help`} title={title} text={help} size="large" onClick={onHelpClick} dialogId={helpDialogId} />;
  return <div ref={hostRef} className="section-heading">
    <div className="section-heading-title">
      <h2 id={id}>{title}</h2>
      {!liquidGlass && helpControl}
      {liquidGlass && inVisiblePanel && toolbarSlot && helpControl
        ? createPortal(<span className="liquid-toolbar-hint">{helpControl}</span>, toolbarSlot)
        : null}
    </div>
    {description != null && <p>{description}</p>}
  </div>;
}

export function SettingsGroup({ className = "settings-list", children, ...attributes }) {
  return <div className={className} {...attributes}>{children}</div>;
}

export function SettingsRow({ className = "settings-row", label, description, descriptionAttributes, children, ...attributes }) {
  const descriptionClassName = ["settings-row-description", descriptionAttributes?.className].filter(Boolean).join(" ");
  return <div className={className} {...attributes}>
    {label != null && <div className="kanban-setting-copy">
      <span className="kanban-setting-title">{label}</span>
      {description != null && <span {...descriptionAttributes} className={descriptionClassName}>{description}</span>}
    </div>}
    {children}
  </div>;
}

export function Switch({ id, label, description, className = "native-accent-control settings-row", inputAttributes, checked, disabled, onChange }) {
  const liquidGlass = liquidGlassControlsEnabled();
  const control = useRef(null);
  const labelId = useId();
  const RowElement = liquidGlass ? "div" : "label";
  const hasExplicitName = inputAttributes?.["aria-label"] || inputAttributes?.["aria-labelledby"];
  function activateFromRow(event) {
    if (!liquidGlass || disabled || event.target.closest("button, input")) return;
    event.preventDefault();
    control.current?.click();
  }
  return <RowElement className={className} {...(liquidGlass ? {} : { htmlFor: id })} onClick={activateFromRow}>
    <span id={liquidGlass ? labelId : undefined}>{label}</span>
    <AdaptiveSwitchControl ref={control} id={id} aria-describedby={description?.id}
      {...(liquidGlass && !hasExplicitName ? { "aria-labelledby": labelId } : {})}
      {...inputAttributes} checked={checked} disabled={disabled} onChange={onChange} />
    {!liquidGlass && <span className="switch-track" aria-hidden="true" />}
    {description && <span className="sr-only" id={description.id}>{description.text}</span>}
  </RowElement>;
}

export function TextField({ label, inputAttributes }) {
  return <label className="input-field" htmlFor={inputAttributes.id}>
    <span>{label}</span>
    <AdaptiveInputControl {...inputAttributes} />
  </label>;
}

export function ReadOnlyTextInput({ inputAttributes }) {
  const className = ["read-only-text-input", inputAttributes.className].filter(Boolean).join(" ");
  return <AdaptiveInputControl {...inputAttributes} className={className} readOnly />;
}

export function FolderPathInput({ className = "", ...attributes }) {
  return <AdaptiveInputControl {...attributes} className={`color-text-input ${className}`.trim()} type="text" readOnly
    role="button" aria-haspopup="dialog" autoComplete="off" spellCheck={false} maxLength={1024} />;
}

export function RevealableTextField({ label, inputAttributes, buttonAttributes, readOnly = false, className = "input-field advanced-row" }) {
  const fieldId = `${inputAttributes.id}-field`;
  return <div className={className}>
    <label htmlFor={inputAttributes.id}>{label}</label>
    <div id={fieldId} className="visibility-field" data-filled={Boolean(inputAttributes.value ?? inputAttributes.defaultValue)}>
      {readOnly ? <ReadOnlyTextInput inputAttributes={inputAttributes} /> : <AdaptiveInputControl {...inputAttributes} />}
      <AdaptiveButton type="button" {...buttonAttributes}>
        <svg className="visibility-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path className="visibility-eye" d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z" />
          <circle className="visibility-eye" cx="10" cy="10" r="2.25" />
          <path className="visibility-slash" d="m3 3 14 14" />
        </svg>
      </AdaptiveButton>
    </div>
  </div>;
}

