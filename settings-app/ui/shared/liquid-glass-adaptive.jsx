import React, { forwardRef } from "react";

const loadLiquidGlass = () => import("../liquid-glass-experiment.jsx");
const LiquidGlassButton = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassButton })));
const LiquidGlassSurface = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassSurface })));
const LiquidGlassInputControl = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassInputControl })));
const LiquidGlassSwitchControl = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassSwitchControl })));
const LiquidGlassSliderControl = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassSliderControl })));
export const LiquidGlassSegmentedControl = React.lazy(() => loadLiquidGlass().then(module => ({ default: module.LiquidGlassSegmentedControl })));

export function liquidGlassControlsEnabled() {
  return typeof document !== "undefined" && document.documentElement.dataset.liquidGlass === "enabled";
}

function classes(...values) {
  return values.filter(Boolean).join(" ");
}

const NormalButton = forwardRef(function NormalButton({ type = "button", variant, className, children, ...attributes }, ref) {
  return <button ref={ref} type={type} className={classes(variant && `button-${variant}`, className) || undefined} {...attributes}>{children}</button>;
});

function suspended(active, fallback, content) {
  if (!active) return fallback;
  return <React.Suspense fallback={fallback}>{content}</React.Suspense>;
}

export const AdaptiveButton = forwardRef(function AdaptiveButton({ className, children, destructive, ...props }, ref) {
  const active = liquidGlassControlsEnabled();
  const normal = <NormalButton ref={ref} className={className} {...props}>{children}</NormalButton>;
  return suspended(active, normal,
    <LiquidGlassButton ref={ref} className={className} destructive={destructive} {...props}>{children}</LiquidGlassButton>);
});

export const AdaptiveGlassSurface = forwardRef(function AdaptiveGlassSurface({ as: Component = "div", className, children, ...props }, ref) {
  const active = liquidGlassControlsEnabled();
  const normal = <Component ref={ref} className={className} {...props}>{children}</Component>;
  return suspended(active, normal,
    <LiquidGlassSurface ref={ref} className={className} {...props}>{children}</LiquidGlassSurface>);
});

export const AdaptiveInputControl = forwardRef(function AdaptiveInputControl(props, ref) {
  const active = liquidGlassControlsEnabled();
  const normal = <input ref={ref} {...props} />;
  return suspended(active, normal, <LiquidGlassInputControl ref={ref} {...props} />);
});

export const AdaptiveSwitchControl = forwardRef(function AdaptiveSwitchControl(props, ref) {
  const active = liquidGlassControlsEnabled();
  const { checked, defaultChecked, onChange, inputMode, ...inputProps } = props;
  const normal = <input ref={ref} type="checkbox" role="switch" checked={checked} defaultChecked={defaultChecked}
    onChange={onChange && (event => onChange(event.currentTarget.checked, event))} {...inputProps} />;
  return suspended(active, normal, <LiquidGlassSwitchControl ref={ref} checked={checked} defaultChecked={defaultChecked} onChange={onChange} {...inputProps} />);
});

export const AdaptiveSliderControl = forwardRef(function AdaptiveSliderControl(props, ref) {
  const active = liquidGlassControlsEnabled();
  const normal = <input ref={ref} type="range" {...props} />;
  return suspended(active, normal, <LiquidGlassSliderControl ref={ref} {...props} />);
});

export function AdaptiveSidebarActionButton({ liquidGlassActive = false, icon, normalContent, loading, className, children, "data-sidebar-tooltip": sidebarTooltip, ...props }) {
  const tooltip = sidebarTooltip ?? props["aria-label"] ?? props.title;
  const normal = <NormalButton className={className} data-sidebar-tooltip={tooltip} {...props}>{normalContent ?? children}</NormalButton>;
  if (!liquidGlassActive) return normal;
  return <React.Suspense fallback={normal}>
    <LiquidGlassButton size="sm" icon={icon} loading={loading} className={className} data-sidebar-tooltip={tooltip} {...props}>{children}</LiquidGlassButton>
  </React.Suspense>;
}
