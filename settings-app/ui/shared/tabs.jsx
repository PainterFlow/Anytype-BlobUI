import React, { cloneElement, useLayoutEffect, useRef } from "react";
import { Button } from "./settings-controls.jsx";
import { LiquidGlassSegmentedControl, liquidGlassControlsEnabled } from "./liquid-glass-adaptive.jsx";


let tabMeasureCanvas;

function measureGlassTabWidth(titles, anchor) {
  if (!anchor || typeof document === "undefined") return 136;
  tabMeasureCanvas ||= document.createElement("canvas");
  const context = tabMeasureCanvas.getContext("2d");
  if (!context) return 136;
  const tab = anchor.querySelector(".lg-tab") || anchor;
  const style = getComputedStyle(tab);
  context.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].filter(Boolean).join(" ");
  const widest = Math.max(0, ...titles.map(title => context.measureText(title).width));
  return Math.min(220, Math.max(112, Math.ceil(widest + 34)));
}

export function Tabs({ id, label, items, selected, onSelect, className = "advanced-tabs", useChildPanels = false, children }) {
  const strip = useRef(null);
  const glassStrip = useRef(null);
  const buttons = useRef([]);
  const panels = useRef([]);
  const previous = useRef(selected);
  const liquidGlass = liquidGlassControlsEnabled();

  function syncGlassTabs() {
    const glassTabs = [...(glassStrip.current?.querySelectorAll(".lg-tab") || [])];
    glassTabs.forEach((tab, index) => {
      if (!items[index]) return;
      tab.id = items[index].tabId;
      tab.setAttribute("aria-controls", items[index].panelId);
    });
  }

  function syncGlassTabWidth() {
    if (!glassStrip.current) return;
    const width = measureGlassTabWidth(items.map(item => item.title), glassStrip.current);
    glassStrip.current.style.setProperty("--lg-tab-width", width + "px");
  }

  function setGlassStrip(node) {
    glassStrip.current = node;
    if (node) {
      syncGlassTabs();
      syncGlassTabWidth();
    }
  }

  useLayoutEffect(() => {
    if (!liquidGlass) return undefined;
    syncGlassTabWidth();
    let active = true;
    document.fonts?.ready.then(() => {
      if (active) syncGlassTabWidth();
    });
    return () => { active = false; };
  }, [liquidGlass, items]);

  useLayoutEffect(() => {
    if (liquidGlass) {
      syncGlassTabs();
      const oldIndex = previous.current;
      previous.current = selected;
      if (oldIndex === selected) return undefined;
      const page = glassStrip.current?.closest(".page-content");
      if (page) page.scrollTop = 0;
      if (panels.current[oldIndex]?.contains(document.activeElement)) {
        glassStrip.current?.querySelector(".lg-tab[data-selected]")?.focus({ preventScroll: true });
      }
      return undefined;
    }

    const container = strip.current;
    const button = buttons.current[selected];
    const oldIndex = previous.current;
    previous.current = selected;
    let active = true;
    function refresh(animate = false) {
      if (!active || !button?.offsetWidth) return;
      const left = button.offsetLeft;
      const width = button.offsetWidth;
      const ready = container.classList.contains("indicator-ready");
      // Observer callbacks with unchanged geometry must leave a running transition alone.
      if (!ready || container.style.getPropertyValue("--tab-left") !== left + "px"
        || container.style.getPropertyValue("--tab-width") !== width + "px") {
        const immediate = !animate || !ready;
        if (immediate) {
          container.classList.add("indicator-initializing");
          void container.offsetWidth;
        }
        container.style.setProperty("--tab-left", left + "px");
        container.style.setProperty("--tab-width", width + "px");
        container.classList.add("indicator-ready");
        if (immediate) {
          void container.offsetWidth;
          container.classList.remove("indicator-initializing");
        }
      }
      if (left < container.scrollLeft) container.scrollLeft = left;
      else if (left + width > container.scrollLeft + container.clientWidth) {
        container.scrollLeft = left + width - container.clientWidth;
      }
    }
    const changed = oldIndex !== selected;
    refresh(changed);
    if (changed) {
      const page = container.closest(".page-content");
      if (page) page.scrollTop = 0;
      if (panels.current[oldIndex]?.contains(document.activeElement)) button?.focus({ preventScroll: true });
    }
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => refresh()) : null;
    observer?.observe(container);
    const resize = () => refresh();
    window.addEventListener("resize", resize);
    document.fonts?.ready.then(resize);
    return () => {
      active = false;
      observer?.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [selected, items.length, liquidGlass]);

  function move(event, index) {
    const { key } = event;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
    event.preventDefault();
    const count = items.length;
    const next = key === "Home" ? 0 : key === "End" ? count - 1
      : (index + (key === "ArrowRight" ? 1 : -1) + count) % count;
    const nextButton = liquidGlass
      ? glassStrip.current?.querySelectorAll(".lg-tab")[next]
      : buttons.current[next];
    nextButton?.focus({ preventScroll: true });
    onSelect(next);
  }


  const normalStrip = <div id={id} className={className} role="tablist" aria-label={label} ref={strip}>
    {items.map(({ tabId, panelId, title }, index) =>
      <Button key={tabId} ref={node => { buttons.current[index] = node; }}
        id={tabId} role="tab" aria-selected={index === selected} aria-controls={panelId}
        tabIndex={index === selected ? 0 : -1} onClick={() => onSelect(index)}
        onKeyDown={event => move(event, index)}>{title}</Button>
    )}
  </div>;

  return <>
    {liquidGlass ? <React.Suspense fallback={normalStrip}>
      <LiquidGlassSegmentedControl ref={setGlassStrip} id={id} className={className} aria-label={label}
        items={items.map(({ title }, index) => ({ value: String(index), label: title }))}
        value={String(selected)} onValueChange={value => onSelect(Number(value))} />
    </React.Suspense> : normalStrip}
    {items.map(({ tabId, panelId, panelClassName }, index) => {
      const props = {
        id: panelId, role: "tabpanel", "aria-labelledby": tabId, hidden: index !== selected,
        ref: node => { panels.current[index] = node; },
      };
      if (useChildPanels) return cloneElement(children[index], { ...props, key: panelId });
      return <section key={panelId} className={panelClassName} {...props}>{children[index]}</section>;
    })}
  </>;
}
