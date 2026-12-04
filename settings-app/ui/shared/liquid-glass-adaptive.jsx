import React, { createContext, forwardRef, useContext, useImperativeHandle, useRef } from "react";

export const LiquidGlassSuppressContext = createContext(false);

export function SuppressLiquidGlass({ children }) {
  return <LiquidGlassSuppressContext.Provider value={true}>{children}</LiquidGlassSuppressContext.Provider>;
}

export function useLiquidGlassSuppressed() {
  return useContext(LiquidGlassSuppressContext);
}

export function liquidGlassControlsEnabled() {
  return typeof document !== "undefined" && document.documentElement.dataset.liquidGlass === "enabled";
}

function liquidComponent(name) {
  return typeof window !== "undefined" ? window.__BLOBUI_LIQUID_COMPONENTS__?.[name] : undefined;
}

function liquidElement(name, props, ref) {
  const Component = liquidComponent(name);
  return Component ? <Component ref={ref} {...props} /> : null;
}

export const LiquidGlassSegmentedControl = forwardRef(function LiquidGlassSegmentedControl(props, ref) {
  return liquidElement("LiquidGlassSegmentedControl", props, ref);
});
export const LiquidGlassCombobox = forwardRef(function LiquidGlassCombobox(props, ref) {
  return liquidElement("LiquidGlassCombobox", props, ref);
});
export const LiquidGlassSelect = forwardRef(function LiquidGlassSelect(props, ref) {
  return liquidElement("LiquidGlassSelect", props, ref);
});
export const LiquidGlassMenu = forwardRef(function LiquidGlassMenu(props, ref) {
  return liquidElement("LiquidGlassMenu", props, ref);
});

function classes(...values) {
  return values.filter(Boolean).join(" ");
}

const NormalButton = forwardRef(function NormalButton({ type = "button", variant, className, children, ...attributes }, ref) {
  return <button ref={ref} type={type} className={classes(variant && `button-${variant}`, className) || undefined} {...attributes}>{children}</button>;
});

export const AdaptiveButton = forwardRef(function AdaptiveButton({ className, children, destructive, ...props }, ref) {
  const suppressed = useContext(LiquidGlassSuppressContext);
  const Button = !suppressed && liquidGlassControlsEnabled() && liquidComponent("LiquidGlassButton");
  if (!Button) return <NormalButton ref={ref} className={className} {...props}>{children}</NormalButton>;
  return <Button ref={ref} className={className} destructive={destructive} {...props}>{children}</Button>;
});

export const AdaptiveGlassSurface = forwardRef(function AdaptiveGlassSurface({ as: Component = "div", className, children, ...props }, ref) {
  const suppressed = useContext(LiquidGlassSuppressContext);
  const Surface = !suppressed && liquidGlassControlsEnabled() && liquidComponent("LiquidGlassSurface");
  if (!Surface) return <Component ref={ref} className={className} {...props}>{children}</Component>;
  return <Surface ref={ref} className={className} {...props}>{children}</Surface>;
});

function inputEvent(input) {
  return {
    currentTarget: input,
    target: input,
    preventDefault() {},
    stopPropagation() {},
  };
}

export const AdaptiveInputControl = forwardRef(function AdaptiveInputControl({ onChange, onInput, onValueChange, ...props }, ref) {
  const suppressed = useContext(LiquidGlassSuppressContext);
  const Input = !suppressed && liquidGlassControlsEnabled() && liquidComponent("LiquidGlassInputControl");
  if (!Input) return <input ref={ref} onChange={onChange} onInput={onInput} {...props} />;
  const innerRef = useRef(null);
  useImperativeHandle(ref, () => innerRef.current);
  return <Input ref={innerRef} {...props} onValueChange={value => {
    const input = innerRef.current;
    onValueChange?.(value);
    if (input) {
      const event = inputEvent(input);
      onChange?.(event);
      onInput?.(event);
    }
  }} />;
});

export const AdaptiveSwitchControl = forwardRef(function AdaptiveSwitchControl(props, ref) {
  const { checked, defaultChecked, onChange, inputMode, ...inputProps } = props;
  const Switch = liquidGlassControlsEnabled() && liquidComponent("LiquidGlassSwitchControl");
  if (!Switch) {
    return <input ref={ref} type="checkbox" role="switch" checked={checked} defaultChecked={defaultChecked}
      onChange={onChange && (event => onChange(event.currentTarget.checked, event))} {...inputProps} />;
  }
  return <Switch ref={ref} checked={checked} defaultChecked={defaultChecked} onChange={onChange} {...inputProps} />;
});

export const AdaptiveSliderControl = forwardRef(function AdaptiveSliderControl(props, ref) {
  const Slider = liquidGlassControlsEnabled() && liquidComponent("LiquidGlassSliderControl");
  if (!Slider) return <input ref={ref} type="range" {...props} />;
  return <Slider ref={ref} {...props} />;
});

export function AdaptiveSidebarActionButton({ liquidGlassActive = false, icon, normalContent, loading, className, children, "data-sidebar-tooltip": sidebarTooltip, ...props }) {
  const tooltip = sidebarTooltip ?? props["aria-label"] ?? props.title;
  const Button = liquidGlassActive && liquidComponent("LiquidGlassButton");
  if (!Button) {
    return <NormalButton className={className} data-sidebar-tooltip={tooltip} {...props}>{normalContent ?? children}</NormalButton>;
  }
  return <Button size="sm" icon={icon} loading={loading} className={className} data-sidebar-tooltip={tooltip} {...props}>{children}</Button>;
}
