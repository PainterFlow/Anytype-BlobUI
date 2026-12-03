import React, { useEffect, useRef } from "react";
import { useModalController } from "./use-modal-controller.js";
import { useScrollbar } from "./use-scrollbar.js";
import { createPortal } from "react-dom";
import { AdaptiveButton, liquidGlassControlsEnabled } from "./liquid-glass-adaptive.jsx";

export function SettingsDialog({ id, title, open, onClose, children, className = "" }) {
  const backdrop = useRef(null), dialog = useRef(null), close = useRef(null);
  const controller = useModalController({
    backdrop, dialog, initialFocus: close,
    inertTargets: () => [document.getElementById("settings-shell"), document.getElementById("title-drag-region")].filter(Boolean),
    onClose,
  });
  useScrollbar(dialog, { active: open, deps: [open] });
  useEffect(() => {
    if (open) controller.current?.open();
    else if (controller.current?.isOpen()) controller.current.close();
  }, [open]);
  const body = <>
    <header className="calendar-modal-header">
      <h2 id={`${id}-title`}>{title}</h2>
      <AdaptiveButton ref={close} type="button" className="neutral-icon-button calendar-modal-close" aria-label={`Close ${title}`} onClick={() => controller.current?.close()}>×</AdaptiveButton>
    </header>
    {children}
  </>;
  const LiquidCompat = liquidGlassControlsEnabled() && window.__BLOBUI_LIQUID_COMPONENTS__?.LiquidGlassCompatModal;
  if (LiquidCompat) {
    const hostId = id + "-backdrop";
    return createPortal(<>
      <div ref={backdrop} id={hostId} className="confirm-backdrop liquid-glass-modal-host" hidden />
      <LiquidCompat hostId={hostId} dialogRef={dialog} liquidTitle={title} id={id} className={`confirm-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}>{body}</LiquidCompat>
    </>, document.body);
  }
  return createPortal(<div ref={backdrop} className="confirm-backdrop" hidden>
    <section ref={dialog} id={id} className={`confirm-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}>{body}</section>
  </div>, document.body);
}
