import { readFile } from "node:fs/promises";
import type { Node, Parser } from "web-tree-sitter";

export type BashSpan = { start: number; end: number; kind: "word" | "loop-header" | "loop-done" | ";" | "|" | "|&" | "&&" | "||" };
export interface BashAnalyzer {
  (source: string): readonly BashSpan[] | undefined;
  clearCache(): void;
}

const GRAMMAR = new URL("./vendor/tree-sitter-bash.wasm", import.meta.url);
const MAX_SOURCE_LENGTH = 16 * 1024;
const PARSE_BUDGET_MS = 15;
const CACHE_ENTRIES = 32;
const CONTAINERS = new Set(["program", "pipeline", "list", "redirected_statement", "variable_assignments"]);
const SOURCE_SENSITIVE = /\b(?:LINENO|BASH_LINENO|BASH_COMMAND)\b/;
// These builtins can change how subsequent physical lines are parsed or run
// arbitrary code in this shell. Keep their source on its original line.
const PARSE_SENSITIVE_COMMANDS = new Set(["alias", "unalias", "shopt", "set", "eval", "source", ".", "trap", "builtin", "command", "enable"]);

function isCompleteAnsiCString(node: Node): boolean {
  // The grammar can accept an escaped final quote as a closing delimiter.
  const quoted = node.text;
  for (let i = 2; i < quoted.length; i++) {
    if (quoted[i] === "\\") i++;
    else if (quoted[i] === "'") return i === quoted.length - 1;
  }
  return false;
}

function findSpans(root: Node, source: string): BashSpan[] | undefined {
  if (root.hasError) return undefined;
  for (const node of root.descendantsOfType(["comment", "heredoc_redirect", "ansi_c_string", "variable_name", "subscript"])) {
    if (node.type === "comment" || node.type === "heredoc_redirect") return undefined;
    if (node.type === "ansi_c_string" && !isCompleteAnsiCString(node)) return undefined;
    if (node.type === "variable_name" && SOURCE_SENSITIVE.test(node.text)) return undefined;
    if (node.type === "subscript" && SOURCE_SENSITIVE.test(node.childForFieldName("index")?.text ?? "")) return undefined;
  }

  const spans: BashSpan[] = [];
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    switch (node.type) {
      case "for_statement": {
        // Initially support only top-level `for ...; do ...; done` loops.
        // A loop inside a list, redirect, or another compound statement needs
        // additional precedence and indentation handling.
        if (node.parent?.type !== "program") return undefined;
        const children = node.children;
        const body = children.at(-1);
        if (children[0]?.type !== "for" || children.at(-2)?.type !== ";" || body?.type !== "do_group") return undefined;
        const parts = body.children;
        if (parts[0]?.type !== "do" || parts.at(-1)?.type !== "done" || parts.at(-2)?.type !== ";") return undefined;
        spans.push({ start: node.startIndex, end: parts[0].endIndex, kind: "loop-header" });
        pending.push(parts.at(-1)!);
        for (let i = parts.length - 2; i > 0; i--) pending.push(parts[i]);
        break;
      }
      case "done":
        spans.push({ start: node.startIndex, end: node.endIndex, kind: "loop-done" });
        break;
      case ";": case "|": case "|&": case "&&": case "||":
        spans.push({ start: node.startIndex, end: node.endIndex, kind: node.type });
        break;
      case "command":
        // The grammar can represent Bash's timing keyword as a command name.
        const name = node.childForFieldName("name")?.text;
        // Quoted, escaped, or expanded names could invoke one of the same
        // builtins without spelling it literally in the source.
        if (name === "time" || (name && (PARSE_SENSITIVE_COMMANDS.has(name) || /['"\\$`]/.test(name)))) return undefined;
        // Each immediate child is a complete shell word or redirect. Never
        // descend into it looking for separators, even in a substitution.
        for (const child of node.children) {
          if (!child.isNamed) return undefined;
          spans.push({ start: child.startIndex, end: child.endIndex, kind: "word" });
        }
        break;
      case "variable_assignment": case "file_redirect": case "herestring_redirect":
        spans.push({ start: node.startIndex, end: node.endIndex, kind: "word" });
        break;
      default:
        if (!CONTAINERS.has(node.type)) return undefined;
        // Read source order, not grammar nesting: the tree isn't an execution
        // model and redirections can affect where it groups a list or pipe.
        const children = node.children;
        for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
    }
  }

  const grouped: BashSpan[] = [];
  let end = 0;
  for (const span of spans) {
    const gap = span.start - end;
    if (gap < 0 || span.end <= span.start || span.end > source.length || /[^ ]/.test(source.slice(end, span.start))) return undefined;
    const previous = grouped.at(-1);
    const isOperator = (kind: BashSpan["kind"]) => kind === ";" || kind === "|" || kind === "|&" || kind === "&&" || kind === "||";
    if (previous && isOperator(previous.kind) && isOperator(span.kind)) return undefined;
    // Don't add a space inside adjacent text, e.g. a word with an attached redirect.
    if (previous?.kind === "word" && span.kind === "word" && gap === 0) previous.end = span.end;
    else grouped.push(span);
    end = span.end;
  }
  const last = grouped.at(-1)?.kind;
  return (last === "word" || last === "loop-done" || last === ";") && !/[^ ]/.test(source.slice(end)) ? grouped : undefined;
}

function cacheAnalysis(parser: Parser): BashAnalyzer {
  const cache = new Map<string, readonly BashSpan[] | undefined>();
  function analyze(source: string): readonly BashSpan[] | undefined {
    // Preserve physical lines and don't parse large payloads on the render path.
    if (source.length > MAX_SOURCE_LENGTH || /[\r\n\t]/.test(source)) return undefined;
    if (cache.has(source)) {
      const cached = cache.get(source);
      cache.delete(source);
      cache.set(source, cached);
      return cached;
    }

    let spans: BashSpan[] | undefined;
    try {
      const deadline = performance.now() + PARSE_BUDGET_MS;
      const tree = parser.parse(source, null, { progressCallback: () => performance.now() > deadline });
      if (tree) {
        try { spans = findSpans(tree.rootNode, source); }
        finally { tree.delete(); }
      } else {
        parser.reset();
      }
    } catch {
      parser.reset();
    }
    if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(source, spans);
    return spans;
  }
  return Object.assign(analyze, { clearCache: () => cache.clear() });
}

async function startRuntime() {
  const runtime = await import("web-tree-sitter");
  await runtime.Parser.init();
  return runtime;
}

let runtime: ReturnType<typeof startRuntime> | undefined;

export async function loadBashAnalyzer(grammar = GRAMMAR): Promise<BashAnalyzer | undefined> {
  try {
    const { Language, Parser } = await (runtime ??= startRuntime());
    const language = await Language.load(await readFile(grammar));
    const parser = new Parser();
    try {
      parser.setLanguage(language);
      return cacheAnalysis(parser);
    } catch {
      parser.delete();
    }
  } catch {
    // Missing or incompatible WASM must not prevent tool inspection.
  }
  return undefined;
}
