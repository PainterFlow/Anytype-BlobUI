import React, { useEffect, useRef, useState } from "react";
import {
  Button as GlassButton,
  Checkbox as GlassCheckbox,
  Combobox as GlassCombobox,
  ContextMenu as GlassContextMenu,
  Dialog as GlassDialog,
  Glass,
  Input as GlassInput,
  Menu as GlassMenu,
  Modal as GlassModal,
  Progress as GlassProgress,
  RadioGroup as GlassRadioGroup,
  ScrollArea as GlassScrollArea,
  SearchField as GlassSearchField,
  SegmentedControl as GlassSegmentedControl,
  Select as GlassSelect,
  Sheet as GlassSheet,
  Sidebar as GlassSidebar,
  SidebarContent as GlassSidebarContent,
  SidebarFooter as GlassSidebarFooter,
  SidebarGroup as GlassSidebarGroup,
  SidebarGroupContent as GlassSidebarGroupContent,
  SidebarGroupLabel as GlassSidebarGroupLabel,
  SidebarHeader as GlassSidebarHeader,
  SidebarInset as GlassSidebarInset,
  SidebarMenu as GlassSidebarMenu,
  SidebarMenuBadge as GlassSidebarMenuBadge,
  SidebarMenuButton as GlassSidebarMenuButton,
  SidebarMenuItem as GlassSidebarMenuItem,
  SidebarMenuSub as GlassSidebarMenuSub,
  SidebarMenuSubButton as GlassSidebarMenuSubButton,
  SidebarMenuSubItem as GlassSidebarMenuSubItem,
  SidebarProvider as GlassSidebarProvider,
  SidebarSeparator as GlassSidebarSeparator,
  SidebarTrigger as GlassSidebarTrigger,
  Slider as GlassSlider,
  Spinner as GlassSpinner,
  Stepper as GlassStepper,
  Switch as GlassSwitch,
  TabBar as GlassTabBar,
  Toolbar as GlassToolbar,
  ToolbarTitle as GlassToolbarTitle,
} from "glisse";
import "../liquid-glass-catalog.css";

function Icon({ path }) {
  return <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
}

const plusIcon = <Icon path="M10 4v12M4 10h12" />;
const searchIcon = <Icon path="m13.5 13.5 3 3M8.5 14a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11Z" />;
const folderIcon = <Icon path="M2.5 5.5h5l1.5 2h8.5v8a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5v-10Z" />;
const heartIcon = <Icon path="M10 17s-6.5-4-6.5-9A3.5 3.5 0 0 1 10 5.7 3.5 3.5 0 0 1 16.5 8c0 5-6.5 9-6.5 9Z" />;

async function closeCatalogWindow() {
  try {
    const current = window.__TAURI__?.window?.getCurrentWindow?.();
    if (current) await current.close();
    else window.close();
  } catch (error) {
    console.error("Could not close the Liquid Glass component catalog.", error);
  }
}

function Example({ title, description, children, wide = false }) {
  return <Glass variant="regular" className={`liquid-example${wide ? " liquid-example-wide" : ""}`}>
    <div className="liquid-example-heading">
      <h2>{title}</h2>
      {description && <p>{description}</p>}
    </div>
    <div className="liquid-example-body">{children}</div>
  </Glass>;
}

function Row({ children, wrap = true }) {
  return <div className={wrap ? "liquid-row" : "liquid-row liquid-row-nowrap"}>{children}</div>;
}

function paintBackdrop(canvas) {
  if (!canvas?.getContext) return;
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.floor(window.innerWidth * ratio));
  const height = Math.max(1, Math.floor(window.innerHeight * ratio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, width, height);
  const base = context.createLinearGradient(0, 0, width, height);
  base.addColorStop(0, "#0b1028");
  base.addColorStop(0.46, "#24123d");
  base.addColorStop(1, "#071f2d");
  context.fillStyle = base;
  context.fillRect(0, 0, width, height);
  const blobs = [
    [0.18, 0.16, 0.36, "#de50de"],
    [0.78, 0.12, 0.3, "#377aff"],
    [0.62, 0.72, 0.42, "#00a6a6"],
    [0.22, 0.82, 0.32, "#783ee8"],
    [0.94, 0.58, 0.26, "#d84580"],
  ];
  for (const [x, y, radius, color] of blobs) {
    const gradient = context.createRadialGradient(width * x, height * y, 0, width * x, height * y, width * radius);
    gradient.addColorStop(0, color + "d8");
    gradient.addColorStop(0.48, color + "54");
    gradient.addColorStop(1, color + "00");
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
  }
  context.fillStyle = "rgb(0 0 0 / 0.24)";
  context.fillRect(0, 0, width, height);
}

export function LiquidGlassCatalog({ onClose }) {
  const [enabled, setEnabled] = useState(true);
  const [checked, setChecked] = useState(true);
  const [volume, setVolume] = useState(42);
  const [copies, setCopies] = useState(2);
  const [range, setRange] = useState("week");
  const [appearance, setAppearance] = useState("dark");
  const [selectValue, setSelectValue] = useState("blob");
  const [city, setCity] = useState("Paris");
  const [name, setName] = useState("BlobUI");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("components");
  const [sidebarValue, setSidebarValue] = useState("overview");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [message, setMessage] = useState("Interact with a component to preview its state.");
  const backdrop = useRef(null);
  const requestClose = onClose ?? closeCatalogWindow;

  useEffect(() => {
    const redraw = () => paintBackdrop(backdrop.current);
    redraw();
    window.addEventListener("resize", redraw);
    return () => window.removeEventListener("resize", redraw);
  }, []);

  useEffect(() => {
    const closeOnEscape = event => {
      if (event.key !== "Escape" || event.defaultPrevented || dialogOpen || modalOpen || sheetOpen) return;
      event.preventDefault();
      requestClose();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [dialogOpen, modalOpen, requestClose, sheetOpen]);

  const note = text => setMessage(text);
  const selectItems = [
    { value: "blob", label: "Blob Pink" },
    { value: "blue", label: "Blue" },
    { value: "green", label: "Green" },
  ];

  return <main className="liquid-glass-catalog-page" data-theme="dark" aria-labelledby="liquid-glass-catalog-title">
    <canvas ref={backdrop} className="liquid-backdrop" data-glisse-backdrop="" aria-hidden="true" />
    <header className="component-catalog-titlebar liquid-titlebar" data-tauri-drag-region>
      <span className="component-catalog-window-title" data-tauri-drag-region>Liquid Glass component catalog</span>
      <button type="button" className="window-control window-close component-catalog-close" aria-label="Close Liquid Glass component catalog"
        title="Close Liquid Glass component catalog" onClick={requestClose}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 2 8 8m0-8-8 8" /></svg>
      </button>
    </header>

    <div className="liquid-scroll">
      <div className="liquid-content">
        <header className="liquid-heading">
          <h1 id="liquid-glass-catalog-title">Liquid Glass component catalog</h1>
          <p>Interactive Glisse examples over a deliberately colorful glass backdrop. This experiment is visually separate from the normal Settings interface.</p>
        </header>

        <div className="liquid-grid">
          <Example title="Glass surfaces" description="Regular, clear, interactive, tinted, and lens-shaped glass.">
            <div className="liquid-surface-grid">
              <Glass variant="regular" className="liquid-sample-card">Regular surface</Glass>
              <Glass variant="clear" className="liquid-sample-card"><strong>Clear surface</strong></Glass>
              <Glass interactive tint="#de50de" className="liquid-sample-card">Interactive tint</Glass>
              <Glass variant="clear" className="liquid-lens" aria-label="Circular glass lens" />
            </div>
          </Example>

          <Example title="Buttons" description="Glass, filled, destructive, icon, loading, disabled, and sizes.">
            <Row>
              <GlassButton onClick={() => note("Glass button pressed.")}>Glass</GlassButton>
              <GlassButton variant="filled" onClick={() => note("Filled button pressed.")}>Filled</GlassButton>
              <GlassButton destructive onClick={() => note("Destructive button pressed.")}>Delete</GlassButton>
              <GlassButton loading>Loading</GlassButton>
              <GlassButton disabled>Disabled</GlassButton>
            </Row>
            <Row>
              <GlassButton icon={plusIcon} aria-label="Add item" onClick={() => note("Icon button pressed.")} />
              <GlassButton icon={plusIcon} size="sm">Small</GlassButton>
              <GlassButton icon={heartIcon} size="lg">Large</GlassButton>
            </Row>
          </Example>

          <Example title="Choices" description="Switch, checkbox, segmented control, and radio group.">
            <Row>
              <GlassSwitch aria-label="Enable liquid glass" checked={enabled} onCheckedChange={value => { setEnabled(value); note(`Switch is ${value ? "on" : "off"}.`); }} />
              <label className="liquid-inline-label"><GlassCheckbox checked={checked} onCheckedChange={setChecked} /> Enable effects</label>
              <GlassCheckbox aria-label="Partially selected" indeterminate />
            </Row>
            <Row>
              <GlassSegmentedControl aria-label="Preview range" value={range} onValueChange={setRange}
                items={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }]} />
            </Row>
            <GlassRadioGroup aria-label="Appearance" value={appearance} onValueChange={setAppearance} orientation="horizontal"
              items={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "auto", label: "Auto" }]} />
          </Example>

          <Example title="Text and selection" description="Input, search field, select, and combobox.">
            <div className="liquid-field-grid">
              <GlassInput aria-label="Name" value={name} onValueChange={setName} placeholder="Name" clearable />
              <GlassSearchField aria-label="Search components" value={query} onValueChange={setQuery} placeholder="Search components" />
              <GlassSelect aria-label="Accent color" value={selectValue} onValueChange={setSelectValue} items={selectItems} />
              <GlassCombobox aria-label="City" value={city} onValueChange={value => setCity(value || "")}
                items={[{ value: "Lisbon" }, { value: "Paris" }, { value: "Berlin" }, { value: "New York" }, { value: "Tokyo" }]} />
            </div>
          </Example>

          <Example title="Numbers and status" description="Slider, stepper, progress, and spinner.">
            <div className="liquid-number-grid">
              <GlassSlider aria-label="Volume" value={volume} onValueChange={setVolume} />
              <span className="liquid-value">{volume}</span>
              <GlassStepper aria-label="Copies" value={copies} onValueChange={setCopies} min={0} max={10} />
              <span className="liquid-value">{copies} copies</span>
            </div>
            <Row>
              <div className="liquid-progress"><GlassProgress aria-label="Synchronization progress" value={volume} max={100} /></div>
              <GlassProgress aria-label="Indeterminate progress" />
              <GlassSpinner aria-label="Loading preview" />
            </Row>
          </Example>

          <Example title="Menus" description="Menu and right-click context menu.">
            <Row>
              <GlassMenu aria-label="More component actions" items={[
                { label: "Rename", icon: folderIcon, onSelect: () => note("Rename selected.") },
                { label: "Duplicate", icon: plusIcon, onSelect: () => note("Duplicate selected.") },
                "separator",
                { label: "Delete", destructive: true, onSelect: () => note("Delete selected.") },
              ]} />
              <span className="liquid-muted">Right-click the tile for the context menu.</span>
            </Row>
            <GlassContextMenu aria-label="Backdrop preview" items={[
              { label: "Preview", onSelect: () => note("Context preview selected.") },
              { label: "Reset", destructive: true, onSelect: () => note("Context reset selected.") },
            ]}>
              <div className="liquid-context-tile">Context menu target</div>
            </GlassContextMenu>
          </Example>

          <Example title="Navigation bars" description="Tab bar and toolbar.">
            <GlassTabBar value={tab} onValueChange={setTab} items={[
              { value: "components", label: "Components", icon: folderIcon },
              { value: "search", label: "Search", icon: searchIcon },
              { value: "favorites", label: "Favorites", icon: heartIcon },
            ]} />
            <div className="liquid-toolbar-demo">
              <GlassToolbar aria-label="Library toolbar" items={[
                [{ label: "Back", icon: <Icon path="m12 4-6 6 6 6" />, onSelect: () => note("Back pressed.") }],
                <GlassToolbarTitle title="Liquid Glass" subtitle="Component catalog" />,
                "spacer",
                [{ label: "Search", icon: searchIcon, onSelect: () => note("Toolbar search pressed.") }, { label: "Add", icon: plusIcon, onSelect: () => note("Toolbar add pressed.") }],
              ]} />
            </div>
          </Example>

          <Example title="Scrolling content" description="Content fades and blurs beneath bars in a ScrollArea.">
            <div className="liquid-scroll-demo">
              <div className="liquid-scroll-demo-bar"><GlassToolbarTitle title="Inbox" subtitle="Scrolling under the bar" /></div>
              <GlassScrollArea bar={48} className="liquid-scroll-area">
                {Array.from({ length: 14 }, (_, index) => <p key={index}>Message preview {index + 1}: glass content remains readable while scrolling underneath a floating bar.</p>)}
              </GlassScrollArea>
            </div>
          </Example>

          <Example title="Sidebar" description="Provider, trigger, groups, rows, badge, submenu, footer, and inset." wide>
            <div className="liquid-sidebar-demo">
              <GlassSidebarProvider defaultOpen shortcut={false}>
                <GlassSidebar value={sidebarValue} onValueChange={setSidebarValue}>
                  <GlassSidebarHeader><GlassSidebarTrigger aria-label="Toggle sidebar" /><span>BlobUI</span></GlassSidebarHeader>
                  <GlassSidebarContent>
                    <GlassSidebarGroup>
                      <GlassSidebarGroupLabel>Settings</GlassSidebarGroupLabel>
                      <GlassSidebarGroupContent>
                        <GlassSidebarMenu>
                          <GlassSidebarMenuItem>
                            <GlassSidebarMenuButton value="overview" tooltip="Overview"><span className="liquid-sidebar-icon">{folderIcon}</span><span>Overview</span></GlassSidebarMenuButton>
                            <GlassSidebarMenuBadge>4</GlassSidebarMenuBadge>
                          </GlassSidebarMenuItem>
                          <GlassSidebarMenuItem collapsible>
                            <GlassSidebarMenuButton value="experiments" tooltip="Experiments"><span className="liquid-sidebar-icon">{plusIcon}</span><span>Experiments</span></GlassSidebarMenuButton>
                            <GlassSidebarMenuSub>
                              <GlassSidebarMenuSubItem><GlassSidebarMenuSubButton value="liquid-glass">Liquid Glass</GlassSidebarMenuSubButton></GlassSidebarMenuSubItem>
                            </GlassSidebarMenuSub>
                          </GlassSidebarMenuItem>
                        </GlassSidebarMenu>
                      </GlassSidebarGroupContent>
                    </GlassSidebarGroup>
                    <GlassSidebarSeparator />
                  </GlassSidebarContent>
                  <GlassSidebarFooter><span className="liquid-muted">Dark preview</span></GlassSidebarFooter>
                </GlassSidebar>
                <GlassSidebarInset className="liquid-sidebar-inset">
                  <h3>{sidebarValue === "experiments" ? "Experiments" : "Overview"}</h3>
                  <p>SidebarInset represents the application content beside the glass sidebar.</p>
                </GlassSidebarInset>
              </GlassSidebarProvider>
            </div>
          </Example>

          <Example title="Overlays" description="Dialog, modal, and bottom sheet." wide>
            <Row>
              <GlassButton onClick={() => setDialogOpen(true)}>Open dialog</GlassButton>
              <GlassButton onClick={() => setModalOpen(true)}>Open modal</GlassButton>
              <GlassButton variant="filled" onClick={() => setSheetOpen(true)}>Open sheet</GlassButton>
            </Row>
            <p className="liquid-feedback" role="status">{message}</p>
          </Example>
        </div>
      </div>
    </div>

    <GlassDialog open={dialogOpen} onOpenChange={setDialogOpen} title="Discard glass draft?"
      description="This sample dialog demonstrates Glisse overlay focus, dismissal, and action styling."
      actions={<><GlassButton onClick={() => setDialogOpen(false)}>Cancel</GlassButton><GlassButton destructive onClick={() => { setDialogOpen(false); note("Sample dialog confirmed."); }}>Discard</GlassButton></>} />
    <GlassModal open={modalOpen} onOpenChange={setModalOpen} title="Liquid Glass settings" size="md"
      footer={<><GlassButton onClick={() => setModalOpen(false)}>Cancel</GlassButton><GlassButton variant="filled" onClick={() => { setModalOpen(false); note("Sample modal saved."); }}>Save</GlassButton></>}>
      <div className="liquid-modal-content">
        <p>A form or multi-row panel belongs in a modal rather than an alert dialog.</p>
        <GlassInput aria-label="Modal sample setting" defaultValue="Glass setting" clearable />
        <GlassSegmentedControl aria-label="Modal sample mode" defaultValue="preview" items={[{ value: "preview", label: "Preview" }, { value: "live", label: "Live" }]} />
      </div>
    </GlassModal>
    <GlassSheet open={sheetOpen} onOpenChange={setSheetOpen} title="Share preview" closeButton snapPoints={[0.38, 0.72]}>
      <div className="liquid-sheet-content">
        <Glass variant="clear" className="liquid-sample-card"><strong>Draggable glass sheet</strong></Glass>
        <p>Drag the sheet between snap points or downward to close it.</p>
      </div>
    </GlassSheet>
  </main>;
}
