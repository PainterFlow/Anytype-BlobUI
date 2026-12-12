import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  Button as GlisseButton,
  Checkbox as GlisseCheckbox,
  Combobox as GlisseCombobox,
  Dialog as GlisseDialog,
  Glass,
  Input as GlisseInput,
  Menu as GlisseMenu,
  Modal as GlisseModal,
  RadioGroup as GlisseRadioGroup,
  ScrollArea as GlisseScrollArea,
  SearchField as GlisseSearchField,
  Select as GlisseSelect,
  Sheet as GlisseSheet,
  Sidebar as GlisseSidebar,
  SidebarContent as GlisseSidebarContent,
  SidebarGroup as GlisseSidebarGroup,
  SidebarGroupContent as GlisseSidebarGroupContent,
  SidebarGroupLabel as GlisseSidebarGroupLabel,
  SidebarHeader as GlisseSidebarHeader,
  SidebarInset as GlisseSidebarInset,
  SidebarMenu as GlisseSidebarMenu,
  SidebarMenuButton as GlisseSidebarMenuButton,
  SidebarMenuItem as GlisseSidebarMenuItem,
  SidebarMenuSub as GlisseSidebarMenuSub,
  SidebarMenuSubButton as GlisseSidebarMenuSubButton,
  SidebarMenuSubItem as GlisseSidebarMenuSubItem,
  SidebarProvider as GlisseSidebarProvider,
  SidebarTrigger as GlisseSidebarTrigger,
  TabBar,
  Slider as GlisseSlider,
  Switch as GlisseSwitch,
  Toolbar as GlisseToolbar,
  ToolbarTitle as GlisseToolbarTitle,
} from "glisse";

export { GlisseSheet };
export { Stepper as GlisseStepper } from "glisse";

function classes(...values) {
  return values.filter(Boolean).join(" ");
}

function scalarType(type) {
  if (typeof type === "string") return type;
  if (typeof type === "symbol") return String(type);
  return type?.displayName || type?.name || "component";
}

function nodeSignature(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return `text:${node}`;
  if (Array.isArray(node)) return `array:${node.map(nodeSignature).join("|")}`;
  if (React.isValidElement(node)) {
    const props = node.props || {};
    const scalars = Object.keys(props)
      .filter(key => key !== "children" && !key.startsWith("on") && ["string", "number", "boolean"].includes(typeof props[key]))
      .sort()
      .map(key => `${key}=${props[key]}`)
      .join(";");
    return `element:${scalarType(node.type)}:${node.key ?? ""}:${scalars}:${nodeSignature(props.children)}`;
  }
  return typeof node;
}

function useStableNode(node) {
  const stable = useRef({ signature: undefined, node });
  const signature = nodeSignature(node);
  if (stable.current.signature !== signature) stable.current = { signature, node };
  return stable.current.node;
}

export const LiquidGlassButton = forwardRef(function LiquidGlassButton({ className, icon, children, ...props }, ref) {
  const stableIcon = useStableNode(icon);
  const stableChildren = useStableNode(children);
  return <GlisseButton ref={ref} icon={stableIcon} className={classes("liquid-glass-button", className)} {...props}>{stableChildren}</GlisseButton>;
});

export const LiquidGlassSurface = forwardRef(function LiquidGlassSurface({ className, variant = "regular", ...props }, ref) {
  return <Glass ref={ref} variant={variant} className={classes("liquid-glass-surface", className)} {...props} />;
});

export const LiquidGlassInputControl = forwardRef(function LiquidGlassInputControl({ className, value, defaultValue, onValueChange, ...props }, ref) {
  const innerRef = useRef(null);
  useImperativeHandle(ref, () => innerRef.current);
  // Legacy controllers write input.value imperatively. React restores controlled inputs on
  // re-render, so adopt those writes: redefining the instance's value property forwards them
  // into state, keeping the Glisse input controlled without losing externally set values.
  const [adopted, setAdopted] = useState(() => value ?? defaultValue ?? "");
  useEffect(() => {
    if (value !== undefined) setAdopted(value);
  }, [value]);
  useEffect(() => {
    const input = innerRef.current;
    if (!input) return undefined;
    const prototype = Object.getPrototypeOf(input);
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value") ||
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!descriptor?.set || !descriptor?.get) return undefined;
    Object.defineProperty(input, "value", {
      configurable: true,
      get: descriptor.get.bind(input),
      set(next) {
        descriptor.set.call(input, next);
        setAdopted(String(next ?? ""));
      },
    });
    return () => {
      try {
        delete input.value;
      } catch { /* property cleanup is best-effort */ }
    };
  }, []);
  // Revealable fields flip input.type imperatively; adopt the type as well so React does not
  // reset it to the JSX prop on the next render and the reveal actually becomes visible.
  const [adoptedType, setAdoptedType] = useState(props.type);
  useEffect(() => {
    const input = innerRef.current;
    if (!input) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "type");
    if (!descriptor?.set || !descriptor?.get) return undefined;
    Object.defineProperty(input, "type", {
      configurable: true,
      get: descriptor.get.bind(input),
      set(next) {
        descriptor.set.call(input, next);
        setAdoptedType(String(next ?? "text"));
      },
    });
    return () => {
      try {
        delete input.type;
      } catch { /* property cleanup is best-effort */ }
    };
  }, []);
  return <GlisseInput ref={innerRef} className={classes("liquid-glass-input", className)} value={adopted}
    {...props} type={adoptedType ?? props.type}
    onValueChange={next => {
      setAdopted(next);
      onValueChange?.(next);
    }} />;
});

export const LiquidGlassCombobox = forwardRef(function LiquidGlassCombobox({ className, ...props }, ref) {
  return <GlisseCombobox ref={ref} className={classes("liquid-glass-combobox", className)} {...props} />;
});

export const LiquidGlassSearchField = forwardRef(function LiquidGlassSearchField({ className, ...props }, ref) {
  return <GlisseSearchField ref={ref} className={classes("liquid-glass-search", className)} {...props} />;
});

function hintGlyph(variant) {
  if (variant === "dev-info") {
    return <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><g transform="rotate(-45 10 10)"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" transform="scale(.82) translate(.16 .16)" /></g></svg>;
  }
  return variant === "warning"
    ? <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M10 4.8v7" /><path d="M10 15.2h.01" strokeWidth="2.3" /></svg>
    : <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M7.55 7.15a2.55 2.55 0 0 1 5 .43c0 1.77-2.55 1.93-2.55 3.72" /><path d="M10 15.2h.01" strokeWidth="2.15" /></svg>;
}

export function LiquidGlassHintButton({ label, title, text, variant = "info", size = "sm", className, onClick, ...props }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const actionRef = useRef({ onClick, hasSheet: false });
  const hasSheet = !onClick && typeof text === "string" && text.length > 0;
  actionRef.current = { onClick, hasSheet };
  useEffect(() => {
    const button = buttonRef.current;
    if (!button) return undefined;
    const isolate = event => {
      const keyEvent = event.type === "keydown" || event.type === "keyup";
      if (keyEvent && event.key !== "Enter" && event.key !== " ") return;
      event.stopPropagation();
      if (event.type !== "click") return;
      event.preventDefault();
      const action = actionRef.current;
      if (action.onClick) action.onClick(event);
      else if (action.hasSheet) setOpen(true);
    };
    for (const type of ["pointerdown", "mousedown", "mouseup", "keydown", "click"]) {
      button.addEventListener(type, isolate);
    }
    return () => {
      for (const type of ["pointerdown", "mousedown", "mouseup", "keydown", "click"]) {
        button.removeEventListener(type, isolate);
      }
    };
  }, []);
  return <>
    <LiquidGlassButton ref={buttonRef} size={size} icon={hintGlyph(variant)} aria-label={label} title={label}
      className={classes("liquid-hint-button", variant === "warning" && "liquid-hint-warning", variant === "dev-info" && "liquid-hint-dev-info", className)}
      {...props} />
    {hasSheet && <GlisseSheet open={open} onOpenChange={setOpen} title={title} closeButton className="liquid-hint-sheet">
      <p className="liquid-hint-text">{text}</p>
    </GlisseSheet>}
  </>;
}

export const LiquidGlassSelect = forwardRef(function LiquidGlassSelect({ className, ...props }, ref) {
  return <GlisseSelect ref={ref} className={classes("liquid-glass-select", className)} {...props} />;
});

export const LiquidGlassSwitchControl = forwardRef(function LiquidGlassSwitchControl({
  checked, defaultChecked, onChange, onCheckedChange, className, ...props
}, ref) {
  const controlled = checked !== undefined;
  return <GlisseSwitch ref={ref} className={classes("liquid-glass-switch", className)}
    {...(controlled ? { checked } : { defaultChecked })}
    onCheckedChange={next => {
      onCheckedChange?.(next);
      onChange?.(next);
    }}
    {...props} />;
});

export const LiquidGlassSliderControl = forwardRef(function LiquidGlassSliderControl({
  value, defaultValue, onValueChange, onChange, className, min = 0, ...props
}, ref) {
  const inputRef = useRef(null);
  const controlled = value !== undefined;
  const [current, setCurrent] = useState(() => Number(value ?? defaultValue ?? min) || 0);
  useImperativeHandle(ref, () => inputRef.current);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return undefined;
    const sync = () => setCurrent(Number(input.value) || 0);
    input.addEventListener("liquid-glass-value-sync", sync);
    window.dispatchEvent(new CustomEvent("liquid-glass-slider-ready", { detail: { id: input.id } }));
    return () => input.removeEventListener("liquid-glass-value-sync", sync);
  }, []);

  return <GlisseSlider ref={inputRef} className={classes("liquid-glass-slider", className)} min={min}
    value={controlled ? Number(value) || 0 : current}
    onValueChange={next => {
      if (!controlled) setCurrent(next);
      onValueChange?.(next);
    }}
    {...props} />;
});

export const LiquidGlassSegmentedControl = forwardRef(function LiquidGlassSegmentedControl({ className, ...props }, ref) {
  return <TabBar ref={ref} className={classes("liquid-glass-tabs", className)} {...props} />;
});

export const LiquidGlassCheckbox = forwardRef(function LiquidGlassCheckbox({ className, onChange, onCheckedChange, ...props }, ref) {
  const inputRef = useRef(null);
  useImperativeHandle(ref, () => inputRef.current);
  return <GlisseCheckbox ref={inputRef} className={classes("liquid-glass-checkbox", className)}
    onCheckedChange={next => {
      onCheckedChange?.(next);
      const input = inputRef.current;
      if (input) onChange?.({ currentTarget: input, target: input, preventDefault() {}, stopPropagation() {} });
    }} {...props} />;
});

export const LiquidGlassRadioGroup = forwardRef(function LiquidGlassRadioGroup({ className, ...props }, ref) {
  return <GlisseRadioGroup ref={ref} className={classes("liquid-glass-radio-group", className)} {...props} />;
});

export const LiquidGlassMenu = forwardRef(function LiquidGlassMenu({ className, ...props }, ref) {
  return <GlisseMenu ref={ref} className={classes("liquid-glass-menu", className)} {...props} />;
});

function useHostOpen(hostId) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const host = document.getElementById(hostId);
    if (!host) return undefined;
    const sync = () => setOpen(!host.hidden && !host.classList.contains("is-closing"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(host, { attributes: true, attributeFilter: ["hidden", "class"] });
    return () => observer.disconnect();
  }, [hostId]);
  return open;
}

function closeCompatibilityHost(hostId) {
  const host = document.getElementById(hostId);
  if (!host || host.hidden) return;
  host.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
}

export function LiquidGlassCompatModal({ hostId, id, className, children, modal = true, liquidTitle, dialogRef: forwardedDialogRef, ...props }) {
  const open = useHostOpen(hostId);
  const dialogRef = useRef(null);
  const setDialogRef = node => {
    dialogRef.current = node;
    if (forwardedDialogRef) forwardedDialogRef.current = node;
  };
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      const target = dialog?.querySelector("button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex='-1'])");
      if (!dialog?.contains(document.activeElement)) target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => {
    if (open) return undefined;
    const timer = window.setTimeout(() => {
      const dialog = dialogRef.current;
      if (dialog?.open) dialog.close();
    }, 450);
    return () => window.clearTimeout(timer);
  }, [open]);
  const shared = {
    ref: setDialogRef,
    id,
    className: classes("liquid-glass-compat-modal", className),
    open,
    keepMounted: true,
    ...(modal && liquidTitle ? { title: liquidTitle } : {}),
    ...(modal ? {} : {}),
    onOpenChange(next) {
      if (!next) closeCompatibilityHost(hostId);
    },
    ...props,
  };
  return modal
    ? <GlisseModal {...shared}>{children}</GlisseModal>
    : <GlisseDialog {...shared}>{children}</GlisseDialog>;
}

function sidebarValue(page, sectionIndexes) {
  const index = sectionIndexes?.[page];
  return Number.isInteger(index) ? `${page}:${index}` : page;
}

function LiquidGlassNavigationRow({ group, active, activeIndex, expanded, onExpand, onNavigate, onSection }) {
  const open = expanded === group.id || active;
  const content = <>
    {group.icon}
    <span>{group.label}</span>
  </>;
  if (!group.sections?.length) {
    return <GlisseSidebarMenuItem>
      <GlisseSidebarMenuButton id={group.id + "-nav"} isActive={active} value={group.id} tooltip={group.label}
        data-settings-page={group.id} onClick={() => onNavigate(group.id)}>{content}</GlisseSidebarMenuButton>
    </GlisseSidebarMenuItem>;
  }
  return <GlisseSidebarMenuItem collapsible open={open} onOpenChange={next => onExpand(next ? group.id : null)}>
    <GlisseSidebarMenuButton id={group.id + "-nav"} isActive={active} tooltip={group.label}
      data-settings-page={group.id} aria-controls={group.id + "-section-links"} onClick={() => {
        onExpand(open ? null : group.id);
        onNavigate(group.id);
      }}>{content}</GlisseSidebarMenuButton>
    <GlisseSidebarMenuSub id={group.id + "-section-links"}>
      {group.sections.map((section, index) => <GlisseSidebarMenuSubItem key={section.label}>
        <GlisseSidebarMenuSubButton value={`${group.id}:${index}`} isActive={active && activeIndex === index}
          onClick={() => {
            onExpand(group.id);
            onSection(group.id, index);
          }}>{section.icon}<span>{section.label}</span></GlisseSidebarMenuSubButton>
      </GlisseSidebarMenuSubItem>)}
    </GlisseSidebarMenuSub>
  </GlisseSidebarMenuItem>;
}

export function LiquidGlassSettingsNavigation({ application = [], integrations = [], page, sectionIndexes = {}, onNavigate, onSection }) {
  const [expanded, setExpanded] = useState(page);
  const select = value => {
    const [id, index] = String(value).split(":");
    if (index !== undefined) {
      setExpanded(id);
      onSection(id, Number(index));
    } else {
      onNavigate(id);
    }
  };
  const renderGroup = group => <LiquidGlassNavigationRow key={group.id} group={group} active={page === group.id}
    activeIndex={sectionIndexes[group.id]} expanded={expanded} onExpand={setExpanded} onNavigate={onNavigate} onSection={onSection} />;
  return <GlisseSidebar value={sidebarValue(page, sectionIndexes)} onValueChange={select} collapsible="none" aria-label="Settings navigation">
    <GlisseSidebarContent>
      <GlisseSidebarGroup>
        <GlisseSidebarGroupLabel>Application</GlisseSidebarGroupLabel>
        <GlisseSidebarGroupContent><GlisseSidebarMenu id="sidebar-nav">{application.map(renderGroup)}</GlisseSidebarMenu></GlisseSidebarGroupContent>
      </GlisseSidebarGroup>
      <GlisseSidebarGroup>
        <GlisseSidebarGroupLabel>Integrations</GlisseSidebarGroupLabel>
        <GlisseSidebarGroupContent><GlisseSidebarMenu>{integrations.map(renderGroup)}</GlisseSidebarMenu></GlisseSidebarGroupContent>
      </GlisseSidebarGroup>
    </GlisseSidebarContent>
  </GlisseSidebar>;
}

function toolbarIcon(content) {
  return <svg className="action-icon" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{content}</svg>;
}

const windowControlIcons = {
  background: toolbarIcon(<path d="M10 3v10m-4-4 4 4 4-4M3 15v2h14v-2" />),
  minimize: toolbarIcon(<path d="M4 10h12" />),
  fullscreen: toolbarIcon(<path d="M8 3.5H3.5V8M12 3.5h4.5V8M16.5 12v4.5H12M8 16.5H3.5V12" />),
  close: toolbarIcon(<path d="m5 5 10 10M15 5 5 15" />),
};

export function LiquidGlassAppFrame({
  navigation, location = "", children, icons = {}, actions = {}, helpItems = [], logRows = [], logSeverity = "info", logOpen = false, onToggleLogs, copyLogsCopied = false,
  backgroundExperiment = "disabled", fullscreenExperiment = "disabled",
}) {
  const updateItem = actions.updateVisible ? { label: actions.updateTitle || "Update now", icon: icons.update, onSelect: actions.onUpdate, disabled: actions.updateDisabled } : null;
  const restartItem = actions.restartVisible ? { label: "Restart BlobUI", icon: icons.restart, onSelect: actions.onRestart, disabled: actions.restartDisabled } : null;
  const logsItem = { label: "Logs", icon: icons.log, onSelect: onToggleLogs, pressed: logOpen, disabled: logRows.length === 0 };
  const editItems = actions.saveVisible ? [
    { label: actions.saveBusy ? "Saving changes" : "Save changes", icon: icons.save, onSelect: actions.onSave, disabled: actions.saveDisabled || actions.saveBusy },
    { label: "Undo changes", icon: icons.discard, onSelect: actions.onDiscard, disabled: actions.discardDisabled },
  ] : null;
  const windowGroup = [
    backgroundExperiment !== "disabled" && { label: "Run in background", icon: windowControlIcons.background, onSelect: () => actions.onWindowBackground?.() },
    { label: "Minimize window", icon: windowControlIcons.minimize, onSelect: () => actions.onWindowMinimize?.() },
    fullscreenExperiment === "enable-full-screen" && { label: "Full screen", icon: windowControlIcons.fullscreen, onSelect: () => actions.onWindowFullscreen?.() },
  ].filter(Boolean);
  const closeWindowItem = {
    label: backgroundExperiment === "disabled" ? "Close to background" : "Close window",
    icon: windowControlIcons.close,
    onSelect: () => actions.onWindowClose?.(),
  };
  const toolbarItems = [
    <div key="list-slot" id="liquid-toolbar-list-slot" className="liquid-toolbar-list-slot" />,
    <div key="location" className="liquid-toolbar-location" aria-live="polite">{location}</div>,
    "spacer",
    editItems || [],
    [updateItem].filter(Boolean),
    [restartItem].filter(Boolean),
    [logsItem].filter(Boolean),
    <GlisseMenu key="help" aria-label="Help and information" icon={icons.info} align="end" items={helpItems} />,
    <div key="page-slot" id="liquid-toolbar-page-slot" className="liquid-toolbar-page-slot" />,
    ...(windowGroup.length ? [windowGroup] : []),
    [closeWindowItem],
  ];
  useEffect(() => {
    const timers = new WeakMap();
    const onScroll = event => {
      const el = event.target instanceof Element ? event.target : null;
      if (!el) return;
      el.classList.add("is-scrolling");
      const previous = timers.get(el);
      if (previous) window.clearTimeout(previous);
      timers.set(el, window.setTimeout(() => el.classList.remove("is-scrolling"), 900));
    };
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  }, []);
  useEffect(() => {
    const ids = new Map([
      ["Save changes", "save-button"], ["Saving changes", "save-button"], ["Undo changes", "discard-button"],
      ["Restart BlobUI", "restart-button"], ["Logs", "log-button"], [actions.updateTitle || "Update now", "update-now-button"],
      ["Run in background", "window-background"], ["Minimize window", "window-minimize"], ["Full screen", "window-fullscreen"],
      ["Close to background", "window-close"], ["Close window", "window-close"],
    ]);
    document.querySelectorAll(".liquid-settings-toolbar .lg-toolbar-item").forEach(button => {
      const id = ids.get(button.getAttribute("aria-label"));
      if (id) button.id = id;
      if (id === "log-button") button.dataset.severity = logSeverity;
    });
    const helpTrigger = document.querySelector(".liquid-settings-toolbar .lg-menu > button");
    if (helpTrigger) helpTrigger.id = "help-button";
  });
  useEffect(() => {
    if (!logOpen) return undefined;
    const pointer = event => {
      if (!event.target.closest("#log-popup, #log-button")) onToggleLogs?.();
    };
    const key = event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onToggleLogs?.();
      }
    };
    document.addEventListener("mousedown", pointer, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", pointer, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [logOpen, onToggleLogs]);
  return <GlisseSidebarProvider defaultOpen shortcut={false} className="liquid-settings-shell" id="settings-shell">
    {navigation}
    <GlisseSidebarInset className="liquid-settings-inset">
      <GlisseToolbar id="title-drag-region" className="liquid-settings-toolbar" items={toolbarItems} />
      <GlisseScrollArea bar={52} className="liquid-settings-scroll" id="liquid-settings-scroll-view">
        {children}
      </GlisseScrollArea>
      <Glass id="log-popup" className="liquid-logs-panel" hidden={!logOpen} role="complementary" aria-labelledby="log-title">
        <div className="log-heading"><h2 id="log-title">Logs</h2><div className="log-heading-actions">
          <LiquidGlassButton id="copy-logs" size="sm" icon={copyLogsCopied ? icons.copied || icons.copy : icons.copy} aria-label={copyLogsCopied ? "Logs copied" : "Copy all logs"} title={copyLogsCopied ? "Logs copied" : "Copy all logs"} data-copied={String(copyLogsCopied)} />
          <LiquidGlassButton id="clear-logs" size="sm" icon={icons.clear} aria-label="Clear logs" title="Clear logs" />
        </div></div>
        <div id="log-entries" className="log-entries app-scrollbar" role="log" aria-live="polite">
          {logRows.map(({ text, level }, index) => <p key={index} className={"log-entry " + level}>{text}</p>)}
        </div>
        <span id="copy-status" className="sr-only" role="status" />
      </Glass>
    </GlisseSidebarInset>
  </GlisseSidebarProvider>;
}
