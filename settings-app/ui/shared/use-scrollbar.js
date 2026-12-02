import { useEffect } from "react";

function resolveValue(value) {
  if (typeof value === "function") return value();
  if (value && typeof value === "object" && "current" in value) return value.current;
  return value;
}

export function useScrollbar(target, { active = true, contentSelector, deps = [] } = {}) {
  useEffect(() => {
    const container = resolveValue(target);
    if (!active || !container || !window.BlobUI?.Scrollbar) return undefined;
    const scrollbar = window.BlobUI.Scrollbar.attach(container, contentSelector);
    return () => scrollbar.destroy();
  }, [active, contentSelector, ...deps]);
}
