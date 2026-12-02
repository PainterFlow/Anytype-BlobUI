import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  Button as GlisseButton,
  Glass,
  Input as GlisseInput,
  TabBar,
  Slider as GlisseSlider,
  Switch as GlisseSwitch,
} from "glisse";

function classes(...values) {
  return values.filter(Boolean).join(" ");
}

export const LiquidGlassButton = forwardRef(function LiquidGlassButton({ className, ...props }, ref) {
  return <GlisseButton ref={ref} className={classes("liquid-glass-button", className)} {...props} />;
});

export const LiquidGlassSurface = forwardRef(function LiquidGlassSurface({ className, variant = "regular", ...props }, ref) {
  return <Glass ref={ref} variant={variant} className={classes("liquid-glass-surface", className)} {...props} />;
});

export const LiquidGlassInputControl = forwardRef(function LiquidGlassInputControl({ className, ...props }, ref) {
  return <GlisseInput ref={ref} className={classes("liquid-glass-input", className)} {...props} />;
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
