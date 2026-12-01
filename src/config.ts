import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, type ConfigLocationOptions } from "@graelo/pi-ext-config";

export const EXTENSION_ID = "pi-tool-inspector";
export const DEFAULT_THEME = "pi";
export const PRESET_THEMES = [DEFAULT_THEME, "solarized-dark", "solarized-light"] as const;

export function loadInspectorConfig(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
  options?: Pick<ConfigLocationOptions, "agentDir">,
): { theme: string; diagnostics: string[] } {
  const { config, diagnostics } = loadConfig(
    EXTENSION_ID,
    { theme: DEFAULT_THEME },
    {
      ...options,
      cwd: ctx.cwd,
      includeProject: ctx.isProjectTrusted(),
      strategy: "first-match",
    },
  );
  if (typeof config.theme !== "string" || !config.theme.trim()) {
    return { theme: DEFAULT_THEME, diagnostics: [...diagnostics, "'theme' must be a non-empty string"] };
  }
  return { theme: config.theme.trim(), diagnostics };
}
