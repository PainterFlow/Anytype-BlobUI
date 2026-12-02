import { useEffect } from "react";
import { attachScrollbar } from "./scrollbar-controller.js";

function resolveValue(value) {
  if (typeof value === "function") return value();
  if (value && typeof value === "object" && "current" in value) return value.current;
  return value;
}

export function useScrollbar(target, { active = true, contentSelector, deps = [] } = {}) {
  useEffect(() => {
    const container = resolveValue(target);
    if (!active || !container) return undefined;
    const scrollbar = attachScrollbar(container, contentSelector);
    return () => scrollbar.destroy();
  }, [active, contentSelector, ...deps]);
}
