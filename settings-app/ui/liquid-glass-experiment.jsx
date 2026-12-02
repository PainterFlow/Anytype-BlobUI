import React from "react";
import { Button as GlisseButton, Glass, SidebarMenuButton, SidebarMenuSubButton } from "glisse";

function classes(...values) {
  return values.filter(Boolean).join(" ");
}

export function LiquidGlassNavigationButton({ sub = false, active = false, className, children, ...props }) {
  const Component = sub ? SidebarMenuSubButton : SidebarMenuButton;
  return <Component isActive={active} className={classes(sub ? "documentation-item" : "nav-item", active && "active", "liquid-glass-nav-button", className)} {...props}>
    {children}
  </Component>;
}

export function LiquidGlassSidebarActionButton({ icon, className, children, ...props }) {
  return <GlisseButton size="sm" icon={icon} className={classes("liquid-glass-action-button", className)} {...props}>
    {children}
  </GlisseButton>;
}

export default function LiquidGlassExperiment() {
  return <div className="liquid-glass-stage" data-theme="dark" aria-hidden="true">
    <Glass variant="regular" className="liquid-glass-sidebar-material" />
  </div>;
}
