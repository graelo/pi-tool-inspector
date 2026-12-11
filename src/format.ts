import { inspect } from "node:util";
import { getLanguageFromPath, type Theme } from "@earendil-works/pi-coding-agent";
import { escapeControls, syntaxHighlight, type Colorize } from "./highlight.js";
import { renderBashCommand, type ShellLayout } from "./shell-format.js";

export type View = "formatted" | "plain";

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype ? value as Record<string, unknown> : undefined;
}

function serialize(value: unknown): string {
  try {
    const json = JSON.stringify(value, null, 2);
    if (json !== undefined) return json;
  } catch {
    // Tool arguments are normally JSON; still display non-JSON extension values safely.
  }
  return inspect(value, { colors: false, compact: false, depth: null, maxStringLength: null, maxArrayLength: null, customInspect: false });
}

export function indent(text: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return text.split("\n").map((line) => `${pad}${line}`).join("\n");
}

function renderCodeField(tool: string, key: string, args: Record<string, unknown>): string | undefined {
  if (tool === "codemode" && key === "code") return "javascript";
  if (tool === "bash" && key === "command") return "bash";
  if (tool === "powershell" && key === "command") return "powershell";
  if (tool === "write" && key === "content") {
    const path = args.file_path ?? args.path;
    return typeof path === "string" ? getLanguageFromPath(path) ?? "plaintext" : "plaintext";
  }
  return undefined;
}

export function formatArguments(
  tool: string, args: unknown, view: View, syntax: Colorize, layout?: ShellLayout, streaming = false,
): string {
  const data = asRecord(args);
  if (args === undefined) return "";
  if (view === "plain") return escapeControls(serialize(args));
  if (!data || !Object.keys(data).length) return syntaxHighlight(serialize(args), "json", syntax);
  return formatFields(tool, data, syntax, { layout, streaming });
}

function formatFields(
  tool: string, data: Record<string, unknown>, syntax: Colorize,
  { omit, layout, streaming }: { omit?: string; layout?: ShellLayout; streaming?: boolean },
): string {
  return Object.entries(data).filter(([key]) => key !== omit).map(([key, value]) => {
    // Quote unusual keys so empty names, newlines and embedded punctuation stay distinguishable.
    const label = syntax("syntaxVariable", escapeControls(/^[\w-]+$/.test(key) ? key : JSON.stringify(key)));
    const language = typeof value === "string" ? renderCodeField(tool, key, data) : undefined;
    if (language && typeof value === "string" && value !== "") {
      const codeIndent = 2;
      const source = language === "bash" && tool === "bash"
        ? renderBashCommand(value, syntax, layout && { width: layout.width, indent: layout.indent + codeIndent }, streaming)
        : syntaxHighlight(value, language, syntax);
      return `${label}:\n${indent(source, codeIndent)}`;
    }
    const rendered = syntaxHighlight(serialize(value), "json", syntax);
    return rendered.includes("\n") ? `${label}:\n${indent(rendered, 2)}` : `${label}: ${rendered}`;
  }).join("\n");
}

export function formatCall(
  tool: string, args: unknown, view: View, theme: Theme, syntax: Colorize, partial = false, width?: number,
): string {
  let title = syntax("toolTitle", theme.bold(escapeControls(tool)));
  const state = partial ? ` ${syntax("muted", "(arguments streaming)")}` : "";
  const data = tool === "write" && view === "formatted" ? asRecord(args) : undefined;
  const pathKey = data?.file_path == null ? "path" : "file_path";
  const path = data?.[pathKey];
  let body: string;
  if (data && typeof path === "string" && path !== "") {
    const escaped = escapeControls(path);
    const display = escaped !== path || /[\s"\\]/u.test(path) ? escapeControls(JSON.stringify(path)) : escaped;
    title += ` ${syntax("syntaxString", display)}`;
    body = formatFields(tool, data, syntax, { omit: pathKey });
  } else {
    body = formatArguments(tool, args, view, syntax, width === undefined ? undefined : { width, indent: 2 }, partial);
  }
  return body ? `${title}${state}\n${indent(body, 2)}` : `${title}${state}`;
}
