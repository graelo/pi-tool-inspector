import type {
  MessageEndEvent, ToolExecutionEndEvent, ToolExecutionStartEvent, ToolRenderers, ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { asRecord, formatArguments, indent } from "./format.js";
import { escapeControls, syntaxColors } from "./highlight.js";
import { InspectorComponent, type InspectorView } from "./render.js";

type ResultMessage = Extract<MessageEndEvent["message"], { role: "toolResult" }>;
type SavedCalls = NonNullable<ResultMessage["nestedCalls"]>;
type SavedCall = SavedCalls["calls"][number];
type Status = "running" | "ok" | "error" | "cancelled" | "unfinished";

interface BashFailure {
  exitCode: number;
  diagnostic?: string;
}

interface LiveCall {
  id: string;
  name: string;
  args?: unknown;
  status: Status;
  durationMs?: number;
  bashFailure?: BashFailure;
}

interface NativeCall extends LiveCall {
  args: string;
  error?: string;
  cost?: number;
}

interface CallRow extends LiveCall {
  preview?: string;
  argumentsBytes?: number;
  error?: string;
  cost?: number;
  modelRef?: string;
}

function snapshot(value: unknown): unknown {
  try { return structuredClone(value); } catch { return undefined; }
}

function readBashFailure(result: unknown): BashFailure | undefined {
  const data = asRecord(asRecord(result)?.structuredContent);
  const exitCode = data?.exit_code;
  if (typeof exitCode !== "number" || !Number.isInteger(exitCode) || exitCode === 0) return undefined;
  const output = data?.output;
  if (typeof output !== "string") return { exitCode };

  // Bash combines stdout and stderr. Don't label arbitrary output as an error:
  // only add the final line if it looks like a diagnostic. Pi retains the tail.
  const limit = 2048;
  const tail = output.slice(-limit).trimEnd();
  const boundary = tail.lastIndexOf("\n");
  const line = tail.slice(boundary + 1).trimStart();
  if ((boundary < 0 && output.length > limit) || !/^(?:fatal|error|bash|sh): /i.test(line)) return { exitCode };
  const maxDiagnosticLength = 180;
  const chars = Array.from(line);
  const diagnostic = chars.length > maxDiagnosticLength
    ? chars.slice(0, maxDiagnosticLength - 1).join("") + "…"
    : line;
  return { exitCode, diagnostic };
}

export class CodemodeCalls {
  private rootById = new Map<string, string>();
  private live = new Map<string, Map<string, LiveCall>>();
  private saved = new Map<string, SavedCalls>();

  start(event: ToolExecutionStartEvent): void {
    const { parentToolCallId: parent, toolName: name, toolCallId: id } = event;
    if (!parent) {
      if (name === "codemode") {
        this.rootById.set(id, id);
        this.live.set(id, new Map());
      }
      return;
    }
    const root = this.rootById.get(parent);
    if (!root) return;
    this.rootById.set(id, root);
    this.live.get(root)?.set(id, { id, name, args: snapshot(event.args), status: "running" });
  }

  // Use the effective input at result time if another extension changed it
  // after tool_execution_start. This listener never patches input or output.
  result(event: ToolResultEvent): void {
    if (!event.parentToolCallId) return;
    const call = this.getLiveCall(event.toolCallId);
    if (!call) return;
    const args = snapshot(event.input);
    if (args !== undefined) call.args = args;
  }

  end(event: ToolExecutionEndEvent): void {
    const id = event.toolCallId;
    if (!event.parentToolCallId) {
      // Do not retain empty runs. Completed children stay in RAM for transcript review.
      if (this.live.get(id)?.size === 0) this.live.delete(id);
      this.rootById.delete(id);
      return;
    }
    const call = this.getLiveCall(id);
    this.rootById.delete(id);
    if (!call) return;
    call.status = event.isError ? "error" : "ok";
    call.durationMs = event.durationMs;
    if (event.isError && call.name === "bash") call.bashFailure = readBashFailure(event.result);
  }

  remember(message: MessageEndEvent["message"]): void {
    if (message.role === "toolResult" && message.toolName === "codemode" && message.nestedCalls) {
      this.saved.set(message.toolCallId, message.nestedCalls);
    }
  }

  clear(): void {
    this.rootById.clear();
    this.live.clear();
    this.saved.clear();
  }

  describe(id: string, rawDetails: unknown, partial: boolean): { rows: CallRow[]; incomplete: boolean } {
    const live = this.live.get(id);
    const saved = this.saved.get(id);
    const native = nativeCalls(rawDetails);
    const savedById = new Map(saved?.calls.map((call) => [call.id, call]));
    const confirmed = new Set(native.filter((call) => !call.id.endsWith("/?")).map((call) => call.id));
    const pending = new Map<string, LiveCall[]>();
    for (const call of live?.values() ?? []) {
      if (parentOf(call.id) !== id || confirmed.has(call.id)) continue;
      const sameName = pending.get(call.name) ?? [];
      sameName.push(call);
      pending.set(call.name, sameName);
    }

    const rows = new Map<string, CallRow>();
    for (const [i, call] of native.entries()) {
      if (call.id.endsWith("/?")) {
        // Pi's provisional IDs are not unique. Take order from the provisional
        // row but show a live row as-is; never mix its status or args with another call.
        const running = pending.get(call.name)?.shift();
        if (running) rows.set(running.id, toRow(running, savedById.get(running.id), undefined, partial));
        else if (partial) rows.set(`${call.id}:${i}`, toRow(undefined, undefined, { ...call, id: `${call.id}:${i}` }, partial));
      } else {
        rows.set(call.id, toRow(live?.get(call.id), savedById.get(call.id), call, partial));
      }
    }
    for (const call of live?.values() ?? []) {
      if (!rows.has(call.id)) rows.set(call.id, toRow(call, savedById.get(call.id), undefined, partial));
    }
    for (const call of savedById.values()) {
      if (!rows.has(call.id)) rows.set(call.id, toRow(undefined, call, undefined, partial));
    }

    // Group deeper descendants beneath their parent rather than mistaking a
    // native model operation's synthetic ID for a parent/child relationship.
    const children = new Map<string, CallRow[]>();
    for (const row of rows.values()) {
      const parent = parentOf(row.id);
      const key = rows.has(parent) && parent !== row.id ? parent : id;
      const group = children.get(key) ?? [];
      group.push(row);
      children.set(key, group);
    }
    const ordered: CallRow[] = [];
    const append = (parent: string) => {
      for (const row of children.get(parent) ?? []) {
        ordered.push(row);
        if (row.id !== parent) append(row.id);
      }
    };
    append(id);
    return { rows: ordered, incomplete: saved?.complete === false && !live?.size };
  }

  private getLiveCall(id: string): LiveCall | undefined {
    const root = this.rootById.get(id);
    return root ? this.live.get(root)?.get(id) : undefined;
  }
}

function parentOf(id: string): string {
  return id.slice(0, id.lastIndexOf("/"));
}

function nativeCalls(value: unknown): NativeCall[] {
  const calls = asRecord(value)?.calls;
  if (!Array.isArray(calls)) return [];
  return calls.filter((entry): entry is NativeCall => {
    const call = asRecord(entry);
    return !!call && typeof call.id === "string" && typeof call.name === "string" && typeof call.args === "string"
      && (call.status === "running" || call.status === "ok" || call.status === "error" || call.status === "cancelled");
  });
}

function toRow(live: LiveCall | undefined, saved: SavedCall | undefined, native: NativeCall | undefined, partial: boolean): CallRow {
  const call = native ?? live ?? saved!;
  const args = live?.args !== undefined ? live.args : saved?.arguments;
  const status = native && native.status !== "running" ? native.status : live?.status ?? saved?.status ?? call.status;
  const modelCall = !!native && !live && !saved && native.id.includes("/models.");
  return {
    id: call.id,
    name: call.name,
    args,
    status: !partial && status === "running" ? "unfinished" : status,
    durationMs: native?.durationMs ?? live?.durationMs ?? saved?.durationMs,
    bashFailure: live?.bashFailure,
    error: native?.error ?? saved?.error,
    cost: native?.cost,
    modelRef: modelCall ? native?.args : undefined,
    preview: args === undefined && !modelCall ? native?.args : undefined,
    argumentsBytes: saved?.argumentsBytes,
  };
}

const STATUS = {
  running: ["…", "warning"], ok: ["✓", "success"], error: ["✗", "error"],
  cancelled: ["⊘", "muted"], unfinished: ["?", "warning"],
} as const;

export function withCodemodeResult(native: ToolRenderers, calls: CodemodeCalls, view: InspectorView): ToolRenderers {
  const { renderResult } = native;
  if (!renderResult) return native;
  return {
    ...native,
    renderResult(result, options, theme, context) {
      // Pi 1.7 passes isError in its HTML export adapter, but not in TUI slots.
      // Do not let an export pick up the inspector's in-memory argument cache.
      const isExport = Object.hasOwn(result, "isError");
      const panel = InspectorComponent.from(context.lastComponent, view);
      panel.refreshRow = isExport ? undefined : context.invalidate;
      panel.clear();
      if (!isExport && view.view === "formatted" && view.excludedTools.has("codemode")) {
        panel.native = renderResult(result, options, theme, { ...context, lastComponent: panel.native });
        panel.addChild(panel.native ?? new Text("", 0, 0));
        return panel;
      }
      const details = asRecord(result.details);
      const attributes = isExport ? undefined : calls.describe(context.toolCallId, details, options.isPartial);
      if (attributes?.rows.length || attributes?.incomplete) {
        const syntax = syntaxColors(theme, view.theme, view.themeOverride);
        const baseDepth = context.toolCallId.split("/").length;
        const mode = view.view;
        const lines: Array<string | ((width: number) => string)> = [syntax("toolTitle", theme.bold("Nested calls"))];
        for (const call of attributes.rows) {
          const depth = Math.max(1, call.id.split("/").length - baseDepth);
          const padding = call.modelRef !== undefined ? 2 : depth * 2;
          const [mark, tone] = STATUS[call.status];
          const duration = typeof call.durationMs === "number" ? ` · ${Math.round(call.durationMs)} ms` : "";
          const cost = typeof call.cost === "number" ? ` · $${call.cost.toPrecision(3)}` : "";
          const failure = call.status === "error" ? call.bashFailure : undefined;
          const exit = failure ? syntax("error", ` · exit ${failure.exitCode}`) : "";
          const title = `${syntax(tone, mark)} ${syntax("toolTitle", escapeControls(call.name))}${syntax("dim", duration + cost)}${exit}`;
          lines.push(indent(title, padding));
          if (mode === "formatted" && view.excludedTools.has(call.name)) {
            // Keep the status row without expanding arguments for excluded tools.
          } else if (call.args !== undefined) {
            const indentation = padding + 2;
            const body = (width?: number) => indent(formatArguments(call.name, call.args, mode, syntax,
              width === undefined ? undefined : { width, indent: indentation }), indentation);
            lines.push(mode === "formatted" && call.name === "bash" ? body : body());
          } else if (call.modelRef !== undefined) {
            lines.push(indent(`model: ${escapeControls(call.modelRef)}`, padding + 2));
          } else if (call.preview) {
            lines.push(indent(`${syntax("warning", "Pi argument preview:")} ${escapeControls(call.preview)}`, padding + 2));
          } else {
            const bytes = typeof call.argumentsBytes === "number" ? ` (${call.argumentsBytes} bytes)` : "";
            lines.push(indent(syntax("muted", `Arguments unavailable${bytes}`), padding + 2));
          }
          if (failure?.diagnostic) {
            lines.push(indent(syntax("error", escapeControls(failure.diagnostic)), padding + 2));
          } else if (!failure && call.error) {
            lines.push(indent(syntax("error", `Error preview: ${escapeControls(call.error)}`), padding + 2));
          }
        }
        if (attributes.incomplete) lines.push(syntax("warning", "Pi's saved nested-call record is incomplete."));
        if (lines.every((line) => typeof line === "string")) panel.setBody(`\n${lines.join("\n")}`, 0);
        else panel.setBody((width) => `\n${lines.map((line) => typeof line === "string" ? line : line(width)).join("\n")}`, 0);
      }
      // Retain Pi's script output, artifact links and timing. Suppress only the
      // duplicate call list in a render-local copy of the result.
      const output = !isExport && Array.isArray(details?.calls)
        ? { ...result, details: { ...details, calls: [] } }
        : result;
      panel.native = renderResult(output, options, theme, { ...context, lastComponent: panel.native });
      panel.addChild(panel.native ?? new Text("", 0, 0));
      return panel;
    },
  };
}
