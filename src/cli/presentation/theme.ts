import pc from "picocolors";

/** 语义色集中封装;caps.color=false 时全部透传。 */
export interface Theme {
  accent(text: string): string; // cyan — 唯一 accent
  success(text: string): string; // green
  warning(text: string): string; // yellow
  error(text: string): string; // red
  muted(text: string): string; // dim
  heading(text: string): string; // bold
}

export function createTheme(color: boolean): Theme {
  const c = pc.createColors(color);
  return {
    accent: c.cyan,
    success: c.green,
    warning: c.yellow,
    error: c.red,
    muted: c.dim,
    heading: c.bold,
  };
}
