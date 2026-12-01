import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, type ConfigLocationOptions } from "@graelo/pi-ext-config";

export const EXTENSION_ID = "pi-tool-inspector";
export const DEFAULT_THEME = "pi";
export const PRESET_THEMES = [DEFAULT_THEME, "solarized-dark", "solarized-light"] as const;
export const DEFAULT_EXCLUDED_TOOLS = ["read", "edit", "grep"] as const;

export function loadInspectorConfig(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
  options?: Pick<ConfigLocationOptions, "agentDir">,
): { theme: string; excludedTools: string[]; diagnostics: string[] } {
  const { config, diagnostics } = loadConfig(
    EXTENSION_ID,
    { theme: DEFAULT_THEME, excludedTools: [...DEFAULT_EXCLUDED_TOOLS] },
    {
      ...options,
      cwd: ctx.cwd,
      includeProject: ctx.isProjectTrusted(),
      strategy: "first-match",
    },
  );
  const validTheme = typeof config.theme === "string" && !!config.theme.trim();
  const validExcluded = Array.isArray(config.excludedTools)
    && config.excludedTools.every((name) => typeof name === "string" && !!name.trim());
  if (!validTheme) diagnostics.push("'theme' must be a non-empty string");
  if (!validExcluded) diagnostics.push("'excludedTools' must be an array of non-empty tool names");
  return {
    theme: validTheme ? config.theme.trim() : DEFAULT_THEME,
    excludedTools: validExcluded ? config.excludedTools.map((name) => name.trim()) : [...DEFAULT_EXCLUDED_TOOLS],
    diagnostics,
  };
}
