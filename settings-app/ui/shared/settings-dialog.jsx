import React, { useEffect, useRef } from "react";
import { useModalController } from "./use-modal-controller.js";
import { useScrollbar } from "./use-scrollbar.js";
import { createPortal } from "react-dom";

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
  return createPortal(<div ref={backdrop} className="confirm-backdrop" hidden>
    <section ref={dialog} id={id} className={`confirm-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}>
      <header className="calendar-modal-header">
        <h2 id={`${id}-title`}>{title}</h2>
        <button ref={close} type="button" className="neutral-icon-button calendar-modal-close" aria-label={`Close ${title}`} onClick={() => controller.current?.close()}>×</button>
      </header>
      {children}
    </section>
  </div>, document.body);
}
