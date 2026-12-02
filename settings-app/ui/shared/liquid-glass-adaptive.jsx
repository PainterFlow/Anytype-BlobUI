import React from "react";
import { Button } from "./settings-controls.jsx";

const loadLiquidGlass = () => import("../liquid-glass-experiment.jsx");
const LiquidGlassNavigationButton = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassNavigationButton })));
const LiquidGlassSidebarActionButton = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassSidebarActionButton })));

function classes(...values) {
  return values.filter(Boolean).join(" ");
}

export function AdaptiveNavigationButton({ liquidGlassActive = false, sub = false, active = false, className, children, ...props }) {
  const normal = <Button className={classes(sub ? "documentation-item" : "nav-item", active && "active", className)}
    aria-current={active ? "page" : "false"} {...props}>{children}</Button>;
  if (!liquidGlassActive) return normal;
  return <React.Suspense fallback={normal}>
    <LiquidGlassNavigationButton sub={sub} active={active} className={className} {...props}>{children}</LiquidGlassNavigationButton>
  </React.Suspense>;
}

export function AdaptiveSidebarActionButton({ liquidGlassActive = false, icon, normalContent, loading, className, children, "data-sidebar-tooltip": sidebarTooltip, ...props }) {
  const tooltip = sidebarTooltip ?? props["aria-label"] ?? props.title;
  const normal = <Button className={className} data-sidebar-tooltip={tooltip} {...props}>{normalContent ?? children}</Button>;
  if (!liquidGlassActive) return normal;
  return <React.Suspense fallback={normal}>
    <LiquidGlassSidebarActionButton icon={icon} loading={loading} className={className} data-sidebar-tooltip={tooltip} {...props}>{children}</LiquidGlassSidebarActionButton>
  </React.Suspense>;
}
