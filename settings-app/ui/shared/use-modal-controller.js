import { useEffect, useRef } from "react";
import { createModalController } from "./modal-controller.js";

function resolveValue(value) {
  if (typeof value === "function") return value();
  if (value && typeof value === "object" && "current" in value) return value.current;
  return value;
}

export function useModalController({ backdrop, dialog, initialFocus, fallbackFocus, inertTargets, onClose }) {
  const controller = useRef(null);
  const options = useRef({});
  options.current = { initialFocus, fallbackFocus, onClose };

  useEffect(() => {
    const backdropElement = resolveValue(backdrop);
    const dialogElement = resolveValue(dialog);
    if (!backdropElement || !dialogElement) return undefined;
    const modal = createModalController({
      backdrop: backdropElement,
      dialog: dialogElement,
      initialFocus: () => resolveValue(options.current.initialFocus),
      fallbackFocus: () => resolveValue(options.current.fallbackFocus),
      inertTargets: resolveValue(inertTargets) || [],
      onClose: () => options.current.onClose?.(),
    });
    controller.current = modal;
    return () => {
      modal.destroy();
      if (controller.current === modal) controller.current = null;
    };
  }, []);

  return controller;
}
