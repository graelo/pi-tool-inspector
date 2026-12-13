import { stripTerminalSequences, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { loadBashAnalyzer, type BashAnalyzer } from "./bash-parse.js";
import { escapeControls, syntaxHighlight, type Colorize } from "./highlight.js";

export interface ShellLayout {
  width: number;
  indent: number;
}

const TARGET_WIDTH = 80;
let analyze: BashAnalyzer | undefined;
let startup: Promise<void> | undefined;

export function initializeBashFormatter(): Promise<void> {
  return startup ??= loadBashAnalyzer().then((parser) => { analyze = parser; });
}

export function clearBashAnalysisCache(): void {
  analyze?.clearCache();
}

function displayWidth(source: string): number {
  return visibleWidth(escapeControls(source));
}

// Produce shell continuations separately from purely visual line wrapping.
export function formatBashCommand(command: string, layout?: ShellLayout): string {
  const available = layout ? layout.width - layout.indent : Infinity;
  const target = Math.min(TARGET_WIDTH, available);
  if (target < 4) return command;
  const spans = analyze?.(command);
  if (!spans || spans.length < 2) return command;

  const lines: string[] = [];
  let line = "";
  let column = 0;
  let previousEnd = 0;
  let depth = 0;
  let newLine = false;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    if (span.kind === ";" && i < spans.length - 1) {
      // The unescaped newline replaces this command separator. The header's
      // semicolon is part of the loop-header span and remains intact.
      lines.push(line);
      line = "";
      column = 0;
      previousEnd = span.end;
      newLine = true;
      continue;
    }
    if (span.kind === "loop-done") depth = 0;
    const leadingOperator = span.kind === "|" || span.kind === "|&" || span.kind === "&&" || span.kind === "||";
    // Keep a leading operator with the first word of its command.
    if (leadingOperator) i++;
    const end = spans[i].end;
    const part = command.slice(span.start, end);
    const gap = command.slice(previousEnd, span.start);
    const columns = displayWidth(part);
    const next = spans[i + 1];
    const suffix = next ? next.start - end + 1 : command.length - end;
    if (newLine) {
      column = depth * 2;
      line = " ".repeat(column);
      newLine = false;
    } else if (previousEnd && (leadingOperator || column + gap.length + columns + suffix > target)) {
      lines.push(`${line}${gap}\\`);
      const room = available - columns - suffix;
      column = depth * 2 + (leadingOperator || (room >= 2 && room < 4) ? 2 : 4);
      line = " ".repeat(column);
    } else {
      line += gap;
      column += gap.length;
    }
    line += part;
    column += columns;
    previousEnd = end;
    if (span.kind === "loop-header") {
      lines.push(line);
      line = "";
      column = 0;
      depth = 1;
      newLine = true;
    }
  }
  lines.push(line + command.slice(previousEnd));
  return lines.join("\n");
}

export function renderBashCommand(command: string, syntax: Colorize, layout?: ShellLayout, streaming = false): string {
  const source = streaming ? command : formatBashCommand(command, layout);
  const highlighted = syntaxHighlight(source, "bash", syntax);
  if (!layout) return highlighted;
  const available = layout.width - layout.indent;
  if (available < 4) return highlighted;

  const target = Math.min(TARGET_WIDTH, available);
  const gutter = `${target >= 8 ? "  " : ""}${syntax("dim", "↳")} `;
  const gutterWidth = visibleWidth(gutter);
  const wrapWidth = target - gutterWidth;
  const logical = highlighted.split("\n");
  const display: string[] = [];
  let markNext = false;
  for (const [index, line] of logical.entries()) {
    if (!markNext && visibleWidth(line) <= target) {
      display.push(line);
      continue;
    }
    const markFirst = markNext;
    markNext = false;
    const wrapped = wrapTextWithAnsi(line, wrapWidth);
    // Pi can emit an indentation-only row ahead of a too-wide word. Keep the
    // indent on the first content row instead of showing an empty row.
    const rows = wrapped.filter((row) => stripTerminalSequences(row).trim() !== "");
    if (!rows.length) { display.push(""); continue; }
    if (!markFirst && rows[0] !== wrapped[0]) {
      const indent = Math.min(line.match(/^ */)![0].length, gutterWidth);
      rows[0] = " ".repeat(indent) + rows[0];
    }
    if (source !== command && index < logical.length - 1 && stripTerminalSequences(rows.at(-1)!).trim() === "\\") {
      rows.pop();
      const previous = rows.length - 1;
      const prefixWidth = previous > 0 || markFirst ? gutterWidth : 0;
      if (previous >= 0 && prefixWidth + visibleWidth(rows[previous]) + 2 <= target) {
        rows[previous] += ` ${syntax("text", "\\")}`;
      } else {
        // Never show a standalone synthetic backslash. Mark this particular
        // boundary as visual-only while retaining the other structure.
        markNext = true;
      }
    }
    for (const [row, text] of rows.entries()) display.push(row || markFirst ? gutter + text : text);
  }
  return display.join("\n");
}
