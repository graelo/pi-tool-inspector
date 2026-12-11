import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { CodemodeCalls, withCodemodeResult } from "./codemode.js";
import { DEFAULT_THEME, EXTENSION_ID, loadInspectorConfig, PRESET_THEMES } from "./config.js";
import { InspectorView, withInspectorCall } from "./render.js";
import { clearBashAnalysisCache, initializeBashFormatter } from "./shell-format.js";

function availableThemes(ui: ExtensionUIContext): string[] {
  return [...new Set([...PRESET_THEMES, ...ui.getAllThemes().map(({ name }) => name)])];
}

function setTheme(view: InspectorView, ui: ExtensionUIContext, name: string): boolean {
  const preset = PRESET_THEMES.some((theme) => theme === name);
  const override = preset ? undefined : ui.getTheme(name);
  if (!preset && !override) return false;
  view.theme = name;
  view.themeOverride = override;
  return true;
}

export default async function toolInspector(pi: ExtensionAPI): Promise<void> {
  if (typeof pi.registerToolRenderer !== "function") {
    pi.on("session_start", (_event, ctx) => {
      if (ctx.mode === "tui") ctx.ui.notify(`${EXTENSION_ID} requires Pi 1.7 or later`, "warning");
    });
    return;
  }
  const calls = new CodemodeCalls();
  const view = new InspectorView();

  pi.registerToolRenderer((tool, next) => {
    const base = next();
    const inspector = withInspectorCall(tool, base, view);
    return tool === "codemode" ? withCodemodeResult(inspector, calls, view) : inspector;
  });

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    calls.clear();
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type === "message") calls.remember(entry.message);
    }
    const { theme, excludedTools, diagnostics } = loadInspectorConfig(ctx);
    view.excludedTools = new Set(excludedTools);
    for (const problem of diagnostics) ctx.ui.notify(`${EXTENSION_ID}: ${problem}`, "warning");
    if (!setTheme(view, ctx.ui, theme)) {
      setTheme(view, ctx.ui, DEFAULT_THEME);
      ctx.ui.notify(`${EXTENSION_ID}: Unknown theme '${theme}', using Pi's theme`, "warning");
    }
  });
  pi.on("tool_execution_start", (event, ctx) => { if (ctx.mode === "tui") calls.start(event); });
  pi.on("tool_result", (event, ctx) => { if (ctx.mode === "tui") calls.result(event); });
  pi.on("tool_execution_end", (event, ctx) => { if (ctx.mode === "tui") calls.end(event); });
  pi.on("message_end", (event, ctx) => { if (ctx.mode === "tui") calls.remember(event.message); });
  pi.on("session_shutdown", () => {
    calls.clear();
    clearBashAnalysisCache();
  });

  pi.registerCommand("tool-inspector", {
    description: "Toggle formatted/plain tool arguments, or choose a syntax theme",
    getArgumentCompletions(prefix) {
      const options = ["formatted", "plain", "theme"];
      const matches = options.filter((option) => option.startsWith(prefix));
      return matches.length ? matches.map((option) => ({ value: option, label: option })) : null;
    },
    async handler(args, ctx) {
      if (ctx.mode !== "tui") return;
      const command = args.trim();
      if (!command || command === "plain" || command === "formatted") {
        view.view = command === "plain" || command === "formatted" ? command
          : view.view === "formatted" ? "plain" : "formatted";
        view.refresh();
        ctx.ui.notify(`Tool inspector: ${view.view} arguments`, "info");
      } else if (command === "theme" || command.startsWith("theme ")) {
        const name = command.slice("theme".length).trim() ||
          await ctx.ui.select(`Tool inspector syntax theme (current: ${view.theme})`, availableThemes(ctx.ui));
        if (!name) return;
        if (!setTheme(view, ctx.ui, name)) {
          ctx.ui.notify(`Unknown tool inspector theme '${name}'`, "warning");
          return;
        }
        view.refresh();
        ctx.ui.notify(`Tool inspector: ${name} syntax theme`, "info");
      } else {
        ctx.ui.notify("Usage: /tool-inspector [formatted|plain|theme [name]]", "info");
      }
    },
  });
  await initializeBashFormatter();
}
