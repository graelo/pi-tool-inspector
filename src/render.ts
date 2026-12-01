import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Container, Text, type Component } from "@earendil-works/pi-tui";
import { formatCall, type View } from "./format.js";
import { escapeControls, syntaxColors } from "./highlight.js";
import { DEFAULT_EXCLUDED_TOOLS } from "./config.js";

type CallContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];

// Edit places its diff inside the call component. Custom tools may also put
// controls or other specialized content there, so keep unknown renderers visible.
const NATIVE_HEADER_ONLY = new Set(["bash", "powershell", "read", "write", "grep", "find", "ls", "codemode"]);

export class InspectorView {
  view: View = "formatted";
  theme = "pi";
  excludedTools = new Set<string>(DEFAULT_EXCLUDED_TOOLS);
  themeOverride?: Theme;
  private components = new Set<WeakRef<InspectorComponent>>();

  track(component: InspectorComponent): void {
    this.components.add(new WeakRef(component));
    if (this.components.size % 128 === 0) this.prune(false);
  }

  refresh(): void {
    this.prune(true);
  }

  private prune(refresh: boolean): void {
    for (const ref of this.components) {
      const component = ref.deref();
      if (!component) this.components.delete(ref);
      else if (refresh) component.refreshRow?.();
    }
  }
}

// Keep the downstream slot's component separate: it may expect its own class
// as `lastComponent` or mutate that component from the other render slot.
export class InspectorComponent extends Container {
  native?: Component;
  refreshRow?: () => void;
  body?: Text;
  private padding?: number;

  static from(previous: Component | undefined, view: InspectorView): InspectorComponent {
    if (previous instanceof InspectorComponent) return previous;
    const component = new InspectorComponent();
    view.track(component);
    return component;
  }

  setBody(text: string, padding: number): void {
    if (!this.body) this.body = new Text(text, padding, 0);
    else {
      this.body.setText(text);
      if (padding !== this.padding) this.body.setPaddingX(padding);
    }
    this.padding = padding;
    this.addChild(this.body);
  }
}

export function withInspectorCall(tool: string, native: ToolRenderers | undefined, view: InspectorView): ToolRenderers {
  const keepNative = native?.renderShell === "self" || (!NATIVE_HEADER_ONLY.has(tool) && !tool.startsWith("mcp__"));
  return {
    ...native,
    renderCall(args, theme, context: CallContext) {
      const row = InspectorComponent.from(context.lastComponent, view);
      row.refreshRow = context.invalidate;
      row.clear();
      try {
        row.native = native?.renderCall?.(args, theme, { ...context, lastComponent: row.native });
      } catch {
        // A downstream call renderer should not prevent inspection of the arguments.
        row.native = undefined;
      }
      if (view.view === "formatted" && view.excludedTools.has(tool)) {
        if (row.native) row.addChild(row.native);
        else row.setBody(syntaxColors(theme, view.theme, view.themeOverride)("toolTitle", theme.bold(escapeControls(tool))),
          native?.renderShell === "self" ? context.outputPad : 0);
        return row;
      }
      const syntax = syntaxColors(theme, view.theme, view.themeOverride);
      // Pi does not mark the arguments complete when replaying a saved call.
      const argsStreaming = !context.argsComplete && context.isPartial && !context.executionStarted;
      row.setBody(formatCall(tool, args, view.view, theme, syntax, argsStreaming),
        native?.renderShell === "self" ? context.outputPad : 0);
      if (keepNative && row.native) row.addChild(row.native);
      return row;
    },
    // With no renderer definition, Pi shows the entire result. Adding a call
    // renderer would otherwise switch that row to Pi's shorter result fallback.
    ...(!native && {
      renderResult(result, _options, theme, context) {
        const text = result.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
        return new Text(theme.fg(context.isError ? "error" : "toolOutput", text), 0, 0);
      },
    }),
  };
}
