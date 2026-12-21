import * as React from "react";

export interface SliderProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  value: number;
  max: number;
  min?: number;
  containerStyle?: React.CSSProperties;
  accentColor?: string;
  trackClassName?: string;
}

export const Slider = React.forwardRef<HTMLInputElement, SliderProps>(
  (
    {
      className = "",
      containerStyle,
      value,
      max,
      min = 0,
      accentColor = "var(--accent, var(--blue-9))",
      trackClassName = "h-1 bg-surface-border",
      ...props
    },
    ref
  ) => {
    const rawPercentage = max > min ? ((value - min) / (max - min)) * 100 : 0;
    const percentage = Math.max(0, Math.min(100, Number.isFinite(rawPercentage) ? rawPercentage : 0));

    return (
      <div
        style={containerStyle}
        className={`relative flex h-6 w-full items-center group cursor-pointer ${className}`}
      >
        {/* Actual Input Range element (peer drives accessible focus-visible styling) */}
        <input
          ref={ref}
          type="range"
          min={min}
          max={max}
          value={value}
          className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          {...props}
        />
        {/* Track background */}
        <div
          data-slider-track="true"
          className={`pointer-events-none relative w-full overflow-hidden rounded-full transition-[box-shadow,background-color] duration-250 ease-out peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background ${trackClassName}`}
        >
          {/* Fill indicator */}
          <div
            data-slider-fill="true"
            className="h-full rounded-full transition-[background-color] duration-250 ease-out"
            style={{
              width: `${percentage}%`,
              backgroundColor: accentColor
            }}
          />
        </div>
        {/* Thumb */}
        <div
          data-slider-thumb="true"
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-y-1/2 rounded-full border-[0.5px] border-surface-border bg-foreground shadow-sm opacity-0 scale-75 transition-[opacity,transform] duration-250 ease-out group-hover:opacity-100 group-hover:scale-100 peer-focus-visible:opacity-100 peer-focus-visible:scale-100"
          style={{ left: `calc(${percentage}% - 6px)` }}
        />
      </div>
    );
  }
);
Slider.displayName = "Slider";
