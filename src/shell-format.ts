import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { escapeControls } from "./highlight.js";

// A deliberately limited Bash lexer for display only, not a shell parser.
// Accept simple commands joined by ;, |, or &&. Words can include single or
// ANSI-C quotes, and double quotes can include simple $NAME expansions.
type Token = { start: number; end: number; kind: "word" | ";" | "|" | "&&" };

const COMPOUND_KEYWORDS = new Set([
  "if", "then", "elif", "else", "fi", "case", "esac", "for", "select", "while", "until",
  "in", "do", "done", "function", "time", "coproc",
]);
// Physical line numbers and the current command's source aren't stable across formatting.
const SOURCE_SENSITIVE_VARIABLES = new Set(["LINENO", "BASH_LINENO", "BASH_COMMAND"]);
const VARIABLE_NAME = /[a-zA-Z_][a-zA-Z0-9_]*/y;

export interface ShellLayout {
  width: number;
  indent: number;
}

const TARGET_WIDTH = 80;

function quotedEnd(source: string, start: number): number | undefined {
  const ansi = source.startsWith("$'", start);
  const quote = ansi ? "'" : source[start];
  let i = start + (ansi ? 2 : 1);
  while (i < source.length) {
    const char = source[i];
    if (char === quote) return i + 1;
    if (ansi && char === "\\") {
      if (i + 1 >= source.length) return undefined;
      i += 2;
    } else if (quote === '"' && char === "$") {
      // Only a simple variable name is supported; reject substitutions,
      // parameter operators, special parameters, and a bare dollar sign.
      VARIABLE_NAME.lastIndex = i + 1;
      const name = VARIABLE_NAME.exec(source)?.[0];
      if (!name || SOURCE_SENSITIVE_VARIABLES.has(name)) return undefined;
      i = VARIABLE_NAME.lastIndex;
    } else {
      // Backslashes and command substitutions inside double quotes are not
      // parsed. Single-quoted strings, by contrast, are entirely literal.
      if (quote === '"' && (char === "\\" || char === "`")) return undefined;
      i++;
    }
  }
  return undefined;
}

function tokenize(source: string): Token[] | undefined {
  const tokens: Token[] = [];
  let commandPosition = true;
  let i = 0;
  while (i < source.length) {
    if (source[i] === " ") { i++; continue; }
    const start = i;
    const operator = source.startsWith("&&", i) ? "&&" : source[i] === "|" ? "|" : source[i] === ";" ? ";" : undefined;
    if (operator) {
      i += operator.length;
      // Semicolons may directly follow a word. Other operators must be
      // whitespace-delimited; all operators need a following word.
      if (tokens.at(-1)?.kind !== "word" ||
          (operator !== ";" && source[start - 1] !== " ") ||
          (i < source.length && source[i] !== " ")) return undefined;
      tokens.push({ start, end: i, kind: operator });
      commandPosition = true;
      continue;
    }
    while (i < source.length && source[i] !== " " && source[i] !== ";") {
      const char = source[i];
      if (char === "'" || char === '"' || source.startsWith("$'", i)) {
        const end = quotedEnd(source, i);
        if (end === undefined) return undefined;
        i = end;
      } else {
        if (/[\\&|<>$`#(){}\[\]*?!~]/.test(char)) return undefined;
        i++;
      }
    }
    if (commandPosition) {
      const word = source.slice(start, i);
      if (COMPOUND_KEYWORDS.has(word)) return undefined;
      // Stay conservative after leading assignments, but allow keywords as arguments.
      commandPosition = /^[a-zA-Z_][a-zA-Z0-9_]*\+?=/.test(word);
    }
    tokens.push({ start, end: i, kind: "word" });
  }
  return tokens.length >= 2 && tokens.at(-1)?.kind === "word" ? tokens : undefined;
}

function displayWidth(source: string): number {
  return visibleWidth(escapeControls(source));
}

export function formatBashCommand(command: string, layout?: ShellLayout): string {
  const available = layout ? layout.width - layout.indent : Infinity;
  const target = Math.min(TARGET_WIDTH, available);
  if (target < 1 || /[\r\n\t]/.test(command) || displayWidth(command) <= target) return command;
  const tokens = tokenize(command);
  if (!tokens) return command;

  const lines: string[] = [];
  const prefix = " ".repeat(layout?.indent ?? 0);
  let line = "";
  let column = 0;
  let previousEnd = 0;
  let afterSemicolon = false;
  for (let i = 0; i < tokens.length; i++) {
    const start = tokens[i].start;
    const leadingOperator = tokens[i].kind !== "word";
    // Keep a leading operator with its first word, and a semicolon with the
    // preceding word. Never insert a break inside either of these groups.
    if (leadingOperator) i++;
    const endsWithSemicolon = tokens[i + 1]?.kind === ";";
    if (endsWithSemicolon) i++;

    const end = tokens[i].end;
    const part = command.slice(start, end);
    const gap = command.slice(previousEnd, start);
    const columns = displayWidth(part);
    const next = tokens[i + 1];
    // Reserve room for the original whitespace and the continuation itself.
    const suffix = next ? next.start - end + 1 : command.length - end;
    if (previousEnd && (leadingOperator || afterSemicolon || column + gap.length + columns + suffix > target)) {
      const continued = `${line}${gap}\\`;
      // A word can exceed the viewport. Let Pi soft-wrap it, but never let
      // that wrap put the synthetic backslash on an otherwise empty row.
      if (layout && column + gap.length + 1 > available &&
          wrapTextWithAnsi(prefix + escapeControls(continued), layout.width).at(-1)?.trim() === "\\") {
        return command;
      }
      lines.push(continued);
      const room = available - columns - suffix;
      column = leadingOperator || (room >= 2 && room < 4) ? 2 : 4;
      line = " ".repeat(column);
    } else {
      line += gap;
      column += gap.length;
    }
    line += part;
    column += columns;
    previousEnd = end;
    afterSemicolon = endsWithSemicolon;
  }
  lines.push(line + command.slice(previousEnd));
  return lines.join("\n");
}
