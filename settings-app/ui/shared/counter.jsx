import React from "react";
import { IconButton } from "./settings-controls.jsx";
import { liquidGlassControlsEnabled, useLiquidGlassSuppressed } from "./liquid-glass-adaptive.jsx";
import "./counter.css";

export function Counter({ label, min = 0, max = Infinity, defaultValue = min, step = 1, value = defaultValue, disabled, onChange }) {
  const current = Math.min(max, Math.max(min, value));
  const Stepper = !useLiquidGlassSuppressed() && liquidGlassControlsEnabled() && window.__BLOBUI_LIQUID_COMPONENTS__?.GlisseStepper;
  if (Stepper) {
    return <div className="settings-counter">
      <output>{current}</output>
      <Stepper aria-label={label} value={current} min={min} max={max} step={step}
        disabled={disabled} onValueChange={onChange} />
    </div>;
  }
  return <div className="settings-counter" role="group" aria-label={label}>
    <IconButton aria-label={`Decrease ${label}`} disabled={disabled || current <= min}
      onClick={() => onChange(Math.max(min, current - step))}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h12" /></svg>
    </IconButton>
    <output>{current}</output>
    <IconButton aria-label={`Increase ${label}`} disabled={disabled || current >= max}
      onClick={() => onChange(Math.min(max, current + step))}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h12M10 4v12" /></svg>
    </IconButton>
  </div>;
}
