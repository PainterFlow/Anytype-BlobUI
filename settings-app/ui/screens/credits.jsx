import React, { useEffect, useRef, useState } from "react";
import { loadMarkdownFile, MarkdownView } from "./documentation.jsx";
import { useScrollbar } from "../shared/use-scrollbar.js";

const closeAnimationMs = 300;
const scrollPixelsPerSecond = 22;

export function Credits({ open = false }) {
  const [rendered, setRendered] = useState(false);
  const [closing, setClosing] = useState(false);
  const [payload, setPayload] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const scrollRef = useRef(null);
  const autoScroll = useRef({ stopped: false, resumeAt: 0, heldPointers: new Set() });

  useScrollbar(scrollRef, { active: rendered && !closing, deps: [rendered, payload] });

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      autoScroll.current = { stopped: false, resumeAt: 0, heldPointers: new Set() };
      document.documentElement.classList.add("credits-active");
      return undefined;
    }
    document.documentElement.classList.remove("credits-active");
    if (!rendered) return undefined;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, closeAnimationMs);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  useEffect(() => {
    if (!rendered || payload || loadFailed) return undefined;
    let active = true;
    loadMarkdownFile("./credits.md").then(result => {
      if (active) setPayload(result);
    }).catch(() => {
      if (active) setLoadFailed(true);
    });
    return () => { active = false; };
  }, [rendered, payload, loadFailed]);

  useEffect(() => {
    if (!rendered || closing) return undefined;
    const scroller = scrollRef.current;
    if (!scroller) return undefined;
    scroller.scrollTop = 0;
    const focusTimer = window.requestAnimationFrame(() => scroller.focus({ preventScroll: true }));

    const pauseAutoScroll = (delay = 160) => {
      autoScroll.current.resumeAt = Math.max(autoScroll.current.resumeAt, performance.now() + delay);
    };
    const onWheel = () => pauseAutoScroll();
    const onTouchMove = () => pauseAutoScroll();
    const onPointerDown = event => autoScroll.current.heldPointers.add(event.pointerId);
    const onPointerEnd = event => {
      if (autoScroll.current.heldPointers.delete(event.pointerId)) pauseAutoScroll(120);
    };
    const onBlur = () => {
      if (autoScroll.current.heldPointers.size === 0) return;
      autoScroll.current.heldPointers.clear();
      pauseAutoScroll(120);
    };
    const onKeyDown = event => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) pauseAutoScroll();
    };
    const onScroll = () => {
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
        autoScroll.current.stopped = true;
      }
    };

    let fractionalPixels = 0;
    let frame = 0;
    let previous = performance.now();
    const step = now => {
      const elapsed = Math.min(64, now - previous);
      previous = now;
      const { stopped, heldPointers, resumeAt } = autoScroll.current;
      if (!stopped && heldPointers.size === 0 && now >= resumeAt && scroller.scrollHeight > scroller.clientHeight) {
        // Keep subpixel movement until it adds up to a whole scroll pixel.
        fractionalPixels += elapsed * scrollPixelsPerSecond / 1000;
        const pixels = Math.floor(fractionalPixels);
        if (pixels > 0) {
          scroller.scrollTop += pixels;
          fractionalPixels -= pixels;
        }
        if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) autoScroll.current.stopped = true;
      }
      frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);

    scroller.addEventListener("wheel", onWheel, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: true });
    scroller.addEventListener("pointerdown", onPointerDown);
    scroller.addEventListener("keydown", onKeyDown);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointerup", onPointerEnd, true);
    window.addEventListener("pointercancel", onPointerEnd, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.cancelAnimationFrame(frame);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("pointerdown", onPointerDown);
      scroller.removeEventListener("keydown", onKeyDown);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointerup", onPointerEnd, true);
      window.removeEventListener("pointercancel", onPointerEnd, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [rendered, closing, payload]);

  if (!rendered) return null;
  return <section id="credits" className={"credits" + (closing ? " leaving" : "")} aria-label="BlobUI credits">
    <div id="credits-scroll" ref={scrollRef} className="credits-scroll" tabIndex={-1}>
      {loadFailed ? <p className="credits-status" role="alert">Credits could not be loaded.</p>
        : payload ? <MarkdownView id="credits-content" className="credits-content markdown-content" aria-label="BlobUI credits"
          markdown={payload.markdown} images={payload.images} videos={payload.videos} />
        : <p className="credits-status" role="status">Loading credits…</p>}
    </div>
  </section>;
}
