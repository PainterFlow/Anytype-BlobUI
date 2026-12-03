import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  Button as GlisseButton,
  Combobox as GlisseCombobox,
  Glass,
  Input as GlisseInput,
  Select as GlisseSelect,
  TabBar,
  Slider as GlisseSlider,
  Switch as GlisseSwitch,
} from "glisse";

function classes(...values) {
  return values.filter(Boolean).join(" ");
}

function scalarType(type) {
  if (typeof type === "string") return type;
  if (typeof type === "symbol") return String(type);
  return type?.displayName || type?.name || "component";
}

function nodeSignature(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return `text:${node}`;
  if (Array.isArray(node)) return `array:${node.map(nodeSignature).join("|")}`;
  if (React.isValidElement(node)) {
    const props = node.props || {};
    const scalars = Object.keys(props)
      .filter(key => key !== "children" && !key.startsWith("on") && ["string", "number", "boolean"].includes(typeof props[key]))
      .sort()
      .map(key => `${key}=${props[key]}`)
      .join(";");
    return `element:${scalarType(node.type)}:${node.key ?? ""}:${scalars}:${nodeSignature(props.children)}`;
  }
  return typeof node;
}

function useStableNode(node) {
  const stable = useRef({ signature: undefined, node });
  const signature = nodeSignature(node);
  if (stable.current.signature !== signature) stable.current = { signature, node };
  return stable.current.node;
}

export const LiquidGlassButton = forwardRef(function LiquidGlassButton({ className, icon, children, ...props }, ref) {
  const stableIcon = useStableNode(icon);
  const stableChildren = useStableNode(children);
  return <GlisseButton ref={ref} icon={stableIcon} className={classes("liquid-glass-button", className)} {...props}>{stableChildren}</GlisseButton>;
});

export const LiquidGlassSurface = forwardRef(function LiquidGlassSurface({ className, variant = "regular", ...props }, ref) {
  return <Glass ref={ref} variant={variant} className={classes("liquid-glass-surface", className)} {...props} />;
});

export const LiquidGlassInputControl = forwardRef(function LiquidGlassInputControl({ className, ...props }, ref) {
  return <GlisseInput ref={ref} className={classes("liquid-glass-input", className)} {...props} />;
});

export const LiquidGlassCombobox = forwardRef(function LiquidGlassCombobox({ className, ...props }, ref) {
  return <GlisseCombobox ref={ref} className={classes("liquid-glass-combobox", className)} {...props} />;
});

export const LiquidGlassSelect = forwardRef(function LiquidGlassSelect({ className, ...props }, ref) {
  return <GlisseSelect ref={ref} className={classes("liquid-glass-select", className)} {...props} />;
});

export const LiquidGlassSwitchControl = forwardRef(function LiquidGlassSwitchControl({
  checked, defaultChecked, onChange, onCheckedChange, className, ...props
}, ref) {
  const controlled = checked !== undefined;
  return <GlisseSwitch ref={ref} className={classes("liquid-glass-switch", className)}
    {...(controlled ? { checked } : { defaultChecked })}
    onCheckedChange={next => {
      onCheckedChange?.(next);
      onChange?.(next);
    }}
    {...props} />;
});

export const LiquidGlassSliderControl = forwardRef(function LiquidGlassSliderControl({
  value, defaultValue, onValueChange, onChange, className, min = 0, ...props
}, ref) {
  const inputRef = useRef(null);
  const controlled = value !== undefined;
  const [current, setCurrent] = useState(() => Number(value ?? defaultValue ?? min) || 0);
  useImperativeHandle(ref, () => inputRef.current);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return undefined;
    const sync = () => setCurrent(Number(input.value) || 0);
    input.addEventListener("liquid-glass-value-sync", sync);
    window.dispatchEvent(new CustomEvent("liquid-glass-slider-ready", { detail: { id: input.id } }));
    return () => input.removeEventListener("liquid-glass-value-sync", sync);
  }, []);

  return <GlisseSlider ref={inputRef} className={classes("liquid-glass-slider", className)} min={min}
    value={controlled ? Number(value) || 0 : current}
    onValueChange={next => {
      if (!controlled) setCurrent(next);
      onValueChange?.(next);
    }}
    {...props} />;
});

export const LiquidGlassSegmentedControl = forwardRef(function LiquidGlassSegmentedControl({ className, ...props }, ref) {
  return <TabBar ref={ref} className={classes("liquid-glass-tabs", className)} {...props} />;
});
