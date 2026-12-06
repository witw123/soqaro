"use client";

import { forwardRef, useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { Glass } from "glisse";
import {
  isDarkTheme,
  resolveAppTheme,
  useAppSettings
} from "@/features/settings/settings-store";

export function useSoftGlassState() {
  const uiTheme = useAppSettings((s) => s.uiTheme);
  const themePreference = useAppSettings((s) => s.theme);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  const enabled = hydrated && uiTheme === "soft-glass";
  const mode: "dark" | "light" = isDarkTheme(resolveAppTheme(themePreference)) ? "dark" : "light";
  return { enabled, mode };
}

/**
 * Ambient luminous canvas marked with `data-glisse-backdrop` so Glisse's
 * Liquid Glass components can refract and frost real pixel depth across every
 * browser (Chromium, Safari, Firefox) with zero idle CPU usage.
 */
export function SoftGlassBackdrop() {
  const { enabled, mode } = useSoftGlassState();
  const themePreference = useAppSettings((s) => s.theme);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const draw = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const width = Math.max(640, Math.min(1440, window.innerWidth));
      const height = Math.max(480, Math.min(960, window.innerHeight));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      const rootStyle = getComputedStyle(document.documentElement);
      const accent = rootStyle.getPropertyValue("--accent").trim() || "#0090ff";
      const bg = rootStyle.getPropertyValue("--background").trim() || (mode === "dark" ? "#111113" : "#f0f2f6");
      const slate3 = rootStyle.getPropertyValue("--slate-3").trim() || (mode === "dark" ? "#212225" : "#e8eaf0");
      const slate5 = rootStyle.getPropertyValue("--slate-5").trim() || (mode === "dark" ? "#2e3135" : "#d8dce6");

      // Base canvas fill
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = mode === "dark" ? bg : slate3;
      ctx.fillRect(0, 0, width, height);

      // Soft atmospheric colour pools so Liquid Glass rims have real tonal variation to bend
      const pools =
        mode === "dark"
          ? [
              { x: width * 0.14, y: height * 0.14, r: width * 0.50, color: accent, alpha: 0.42 },
              { x: width * 0.84, y: height * 0.22, r: width * 0.46, color: "#7c5cff", alpha: 0.28 },
              { x: width * 0.54, y: height * 0.86, r: width * 0.54, color: accent, alpha: 0.30 },
              { x: width * 0.20, y: height * 0.78, r: width * 0.38, color: "#2dd4bf", alpha: 0.18 },
              { x: width * 0.88, y: height * 0.76, r: width * 0.40, color: slate5, alpha: 0.34 }
            ]
          : [
              { x: width * 0.14, y: height * 0.12, r: width * 0.48, color: accent, alpha: 0.24 },
              { x: width * 0.85, y: height * 0.18, r: width * 0.44, color: "#8b5cf6", alpha: 0.16 },
              { x: width * 0.50, y: height * 0.88, r: width * 0.52, color: accent, alpha: 0.18 },
              { x: width * 0.18, y: height * 0.76, r: width * 0.36, color: "#38bdf8", alpha: 0.16 },
              { x: width * 0.82, y: height * 0.78, r: width * 0.38, color: "#f59e0b", alpha: 0.10 }
            ];

      for (const pool of pools) {
        const grad = ctx.createRadialGradient(pool.x, pool.y, 0, pool.x, pool.y, pool.r);
        grad.addColorStop(0, pool.color);
        grad.addColorStop(1, "transparent");
        ctx.globalAlpha = pool.alpha;
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      }

      // Subtle soft light ribbon across the center so sidebar/cards/player catch visible refraction
      ctx.globalAlpha = mode === "dark" ? 0.10 : 0.36;
      const ribbon = ctx.createLinearGradient(0, height * 0.15, width, height * 0.85);
      ribbon.addColorStop(0, "transparent");
      ribbon.addColorStop(0.35, mode === "dark" ? "#ffffff" : "#ffffff");
      ribbon.addColorStop(0.65, accent);
      ribbon.addColorStop(1, "transparent");
      ctx.fillStyle = ribbon;
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = 1;
    };

    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [enabled, mode, themePreference]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-glisse-backdrop=""
      className="pointer-events-none fixed inset-0 -z-10 h-full w-full"
    />
  );
}

export interface SoftGlassSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  variant?: "regular" | "clear";
  interactive?: boolean;
  tint?: string;
  glassRadius?: number | string;
  fallbackClassName?: string;
  glassClassName?: string;
  children?: ReactNode;
}

/**
 * Renders a real Glisse `<Glass>` optical surface when `uiTheme === "soft-glass"`,
 * and falls back to a standard `<div>` with `fallbackClassName` in the default theme.
 */
export const SoftGlassSurface = forwardRef<HTMLDivElement, SoftGlassSurfaceProps>(
  function SoftGlassSurface(
    {
      variant = "regular",
      interactive = false,
      tint,
      glassRadius = 20,
      className = "",
      fallbackClassName = "",
      glassClassName = "",
      style,
      children,
      ...rest
    },
    ref
  ) {
    const { enabled, mode } = useSoftGlassState();

    if (!enabled) {
      return (
        <div
          ref={ref}
          className={`${className} ${fallbackClassName}`.trim()}
          style={style}
          {...rest}
        >
          {children}
        </div>
      );
    }

    const mergedStyle: CSSProperties = {
      borderRadius: glassRadius,
      ...style
    };

    return (
      <Glass
        ref={ref}
        variant={variant}
        interactive={interactive}
        tint={tint}
        data-theme={mode}
        data-glisse-surface="true"
        className={`${className} ${glassClassName}`.trim()}
        style={mergedStyle}
        {...rest}
      >
        {children}
      </Glass>
    );
  }
);
