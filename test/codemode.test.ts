import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text, visibleWidth } from "@earendil-works/pi-tui";
import { CodemodeCalls, withCodemodeResult } from "../src/codemode.js";
import { InspectorView } from "../src/render.js";
import { initializeBashFormatter } from "../src/shell-format.js";
import { diagnosticPipeline, licenseLookup } from "./fixtures/bash-formatting.js";
import { ghosttyLoop, gitLoop, simpleChain } from "./fixtures/bash-loops.js";

before(initializeBashFormatter);

type Remembered = Parameters<CodemodeCalls["remember"]>[0];

function start(calls: CodemodeCalls, id: string, name: string, args: unknown, parent?: string) {
  calls.start({ type: "tool_execution_start", toolCallId: id, toolName: name, args, parentToolCallId: parent });
}

function end(calls: CodemodeCalls, id: string, name: string, isError: boolean, parent?: string, result: unknown = {}) {
  calls.end({ type: "tool_execution_end", toolCallId: id, toolName: name, isError, result, parentToolCallId: parent });
}

function remember(calls: CodemodeCalls, nestedCalls: Extract<Remembered, { role: "toolResult" }>["nestedCalls"]) {
  calls.remember({
    role: "toolResult", toolName: "codemode", toolCallId: "cm", nestedCalls,
    content: [], isError: false, timestamp: 0,
  });
}

test("correlates parallel calls by ID without duplicating Pi's provisional rows", () => {
  const calls = new CodemodeCalls();
  start(calls, "cm", "codemode", { code: "fixture" });
  const first = { command: "a".repeat(1_000) };
  start(calls, "cm/1", "bash", first, "cm");
  start(calls, "cm/2", "bash", { command: "second" }, "cm");
  end(calls, "cm/2", "bash", true, "cm");
  const provisional = { id: "cm/?", name: "bash", args: "preview...", status: "running" };
  const second = { id: "cm/2", name: "bash", args: '{"command":"second"}', status: "error" };
  let { rows } = calls.describe("cm", { calls: [provisional, second] }, true);
  assert.deepEqual(rows.map(({ id, status }) => [id, status]), [["cm/1", "running"], ["cm/2", "error"]]);
  assert.deepEqual(rows[0].args, first);
  first.command = "later mutation";
  end(calls, "cm/1", "bash", false, "cm");
  end(calls, "cm", "codemode", false);
  ({ rows } = calls.describe("cm", { calls: [{ ...provisional, id: "cm/1", status: "ok" }, second] }, false));
  assert.deepEqual(rows[0].args, { command: "a".repeat(1_000) });
  assert.equal(rows[1].status, "error");
  assert.equal(rows.length, 2);
});

test("nested Bash failures show the structured exit code and diagnostic instead of noisy output", () => {
  const calls = new CodemodeCalls();
  const preview = "minified bundle starts here";
  const diagnostic = "fatal: not a git repository";
  start(calls, "cm", "codemode", {});
  start(calls, "cm/1", "bash", { command: "rg something dist; git status" }, "cm");
  end(calls, "cm/1", "bash", true, "cm", { structuredContent: {
    exit_code: 128, output: `${preview}${"x".repeat(50_000)}\n${diagnostic}\n`,
  } });
  start(calls, "cm/2", "bash", { command: "echo ordinary output; exit 1" }, "cm");
  end(calls, "cm/2", "bash", true, "cm", { structuredContent: { exit_code: 1, output: "not a diagnostic\n" } });
  end(calls, "cm", "codemode", false);
  const details = { calls: [
    { id: "cm/1", name: "bash", args: "preview", status: "error", error: preview },
    { id: "cm/2", name: "bash", args: "preview", status: "error", error: "not a diagnostic" },
  ] };
  const view = new InspectorView();
  view.excludedTools.add("bash");
  const theme = { fg: (_token: string, value: string) => value, bold: (value: string) => value } as Theme;
  const render = withCodemodeResult({ renderResult: () => new Text("native output", 0, 0) }, calls, view).renderResult!;
  const ctx = {
    toolCallId: "cm", state: {}, args: {}, argsComplete: true, cwd: process.cwd(),
    expanded: false, outputPad: 1, isError: false, isPartial: false, showImages: false,
    lastComponent: undefined, executionStarted: true, durationMs: undefined,
    keyText: () => "", keyHint: () => "", invalidate() {},
  };
  const output = () => render({ content: [], details }, { expanded: false, isPartial: false }, theme, ctx).render(80).join("\n");
  const live = output();
  assert.match(live, /bash · exit 128\s+fatal: not a git repository/);
  assert.match(live, /bash · exit 1\b/);
  assert.doesNotMatch(live, /Error preview|bundle starts here|not a diagnostic/);
  assert.match(live, /native output/);

  calls.clear();
  assert.match(output(), /Error preview: minified bundle starts here/);
  assert.doesNotMatch(output(), /exit 128/);
});

test("shows effective result-hook arguments without editing inputs", () => {
  const calls = new CodemodeCalls();
  start(calls, "cm", "codemode", {});
  start(calls, "cm/1", "mcp__test__search", { q: "before" }, "cm");
  const input = Object.freeze({ q: "after" });
  assert.equal(calls.result({
    type: "tool_result", toolCallId: "cm/1", toolName: "mcp__test__search",
    parentToolCallId: "cm", input, content: [], details: undefined, isError: false,
  }), undefined);
  assert.deepEqual(calls.describe("cm", undefined, true).rows[0].args, input);
  assert.deepEqual(input, { q: "after" });
});

test("keeps only descendants of codemode and groups deeper descendants under the correct call", () => {
  const calls = new CodemodeCalls();
  start(calls, "other", "other", {});
  start(calls, "other/1", "read", {}, "other");
  start(calls, "cm", "codemode", {});
  start(calls, "cm/1", "custom", {}, "cm");
  start(calls, "cm/2", "read", {}, "cm");
  start(calls, "cm/1/1", "bash", {}, "cm/1");
  assert.deepEqual(calls.describe("cm", undefined, true).rows.map(({ id }) => id), ["cm/1", "cm/1/1", "cm/2"]);
  assert.deepEqual(calls.describe("other", undefined, true).rows, []);
  calls.clear();
  assert.deepEqual(calls.describe("cm", undefined, false).rows, []);
});

test("uses saved full arguments and labels absent arguments as previews or unavailable", () => {
  const calls = new CodemodeCalls();
  remember(calls, {
    calls: [
      { id: "cm/1", name: "read", arguments: { path: "full" }, status: "ok" },
      { id: "cm/2", name: "bash", argumentsBytes: 9_000, status: "ok" },
      { id: "cm/3", name: "write", argumentsBytes: 9_500, status: "unfinished" },
    ],
    complete: false,
  });
  const { rows, incomplete } = calls.describe("cm", { calls: [
    { id: "cm/1", name: "read", args: '{"path":"full"}', status: "ok" },
    { id: "cm/2", name: "bash", args: '{"command":"preview...', status: "ok" },
    { id: "cm/models.classify/1", name: "models.classify", args: "local/model", status: "ok" },
  ] }, false);
  assert.equal(incomplete, true);
  assert.deepEqual(rows[0].args, { path: "full" });
  assert.equal(rows[0].preview, undefined);
  assert.equal(rows[1].args, undefined);
  assert.equal(rows[1].preview, '{"command":"preview...');
  assert.equal(rows[2].modelRef, "local/model");
  assert.equal(rows[3].argumentsBytes, 9_500);
  assert.equal(rows[3].status, "unfinished");
});

test("excluded nested tools keep their status but do not expand arguments", () => {
  const calls = new CodemodeCalls();
  start(calls, "cm", "codemode", {});
  start(calls, "cm/1", "todo_write", { todos: [{ content: "hidden marker" }] }, "cm");
  start(calls, "cm/2", "bash", { command: "visible marker" }, "cm");
  const view = new InspectorView();
  view.excludedTools.add("todo_write");
  const theme = { fg: (_token: string, value: string) => value, bold: (value: string) => value } as Theme;
  const renderResult: NonNullable<ToolRenderers["renderResult"]> = () => new Text("output", 0, 0);
  const render = withCodemodeResult({ renderResult }, calls, view).renderResult!;
  const ctx = {
    toolCallId: "cm", state: {}, args: {}, argsComplete: true, cwd: process.cwd(),
    expanded: false, outputPad: 1, isError: false, isPartial: false, showImages: false,
    lastComponent: undefined, executionStarted: true, durationMs: undefined,
    keyText: () => "", keyHint: () => "", invalidate() {},
  };
  for (const mode of ["formatted", "plain"] as const) {
    view.view = mode;
    const output = render({ content: [], details: {} }, { expanded: false, isPartial: false }, theme, ctx).render(80).join("\n");
    assert.match(output, /todo_write/);
    if (mode === "formatted") assert.doesNotMatch(output, /hidden marker/);
    else assert.match(output, /hidden marker/);
    assert.match(output, /visible marker/);
  }
  view.view = "formatted";
  view.excludedTools.clear();
  const output = render({ content: [], details: {} }, { expanded: false, isPartial: false }, theme, ctx).render(80).join("\n");
  assert.match(output, /hidden marker/);
});

test("nested Bash continuations account for depth when the terminal resizes", () => {
  const calls = new CodemodeCalls();
  const word = "x".repeat(67);
  start(calls, "cm", "codemode", {});
  start(calls, "cm/1", "custom", {}, "cm");
  start(calls, "cm/1/1", "bash", { command: `echo ${word} | cat` }, "cm/1");
  const theme = { fg: (_token: string, value: string) => value, bold: (value: string) => value } as Theme;
  const render = withCodemodeResult({ renderResult: () => new Text("native output", 0, 0) }, calls, new InspectorView()).renderResult!;
  const ctx = {
    toolCallId: "cm", state: {}, args: {}, argsComplete: true, cwd: process.cwd(),
    expanded: false, outputPad: 1, isError: false, isPartial: false, showImages: false,
    lastComponent: undefined, executionStarted: true, durationMs: undefined,
    keyText: () => "", keyHint: () => "", invalidate() {},
  };
  const panel = render({ content: [], details: {} }, { expanded: false, isPartial: false }, theme, ctx);
  const tail = (width: number, count: number) => panel.render(width).slice(-count).map((line) => line.trim());
  assert.deepEqual(tail(100, 3), [`echo ${word} \\`, "| cat", "native output"]);
  assert.deepEqual(tail(84, 3), [`echo ${word} \\`, "| cat", "native output"]);
  assert.deepEqual(tail(80, 4), ["echo \\", `${word} \\`, "| cat", "native output"]);
});

test("reported Bash commands render from captured and resumed arguments but not previews", () => {
  const calls = new CodemodeCalls();
  start(calls, "cm", "codemode", {});
  start(calls, "cm/1", "bash", { command: diagnosticPipeline }, "cm");
  remember(calls, { complete: true, calls: [
    { id: "cm/2", name: "bash", arguments: { command: licenseLookup }, status: "ok" },
    { id: "cm/3", name: "bash", argumentsBytes: 9000, status: "ok" },
  ] });
  const details = { calls: [{ id: "cm/3", name: "bash", status: "ok", args: "preview | not-a-pipeline" }] };
  const view = new InspectorView();
  const theme = { fg: (_token: string, value: string) => value, bold: (value: string) => value } as Theme;
  const render = withCodemodeResult({ renderResult: () => new Text("native output", 0, 0) }, calls, view).renderResult!;
  const ctx = {
    toolCallId: "cm", state: {}, args: {}, argsComplete: true, cwd: process.cwd(),
    expanded: false, outputPad: 1, isError: false, isPartial: false, showImages: false,
    lastComponent: undefined, executionStarted: true, durationMs: undefined,
    keyText: () => "", keyHint: () => "", invalidate() {},
  };
  const options = { expanded: false, isPartial: false };
  const result = { content: [], details };
  const panel = render(result, options, theme, ctx);
  for (const width of [60, 80, 160]) {
    const rows = panel.render(width);
    assert.ok(rows.every((line) => visibleWidth(line) <= width));
    const content = rows.map((line) => line.trimEnd()).join("\n");
    assert.match(content, /2>&1 \\\n +\| +sed/);
    assert.match(content, /\n +\| head -5/);
    assert.match(content, /Pi argument preview: preview \| not-a-pipeline/);
  }
  view.view = "plain";
  const raw = render(result, options, theme, { ...ctx, lastComponent: panel }).render(600);
  const commands = raw.map((line) => line.trim()).filter((line) => line.startsWith('"command":'));
  assert.deepEqual(commands.map((line) => JSON.parse(`{${line}}`).command), [diagnosticPipeline, licenseLookup]);
});

test("nested reported loops and command chains use the same structural layout", () => {
  const calls = new CodemodeCalls();
  start(calls, "cm", "codemode", {});
  for (const [index, command] of [ghosttyLoop, gitLoop, simpleChain].entries()) {
    start(calls, `cm/${index + 1}`, "bash", { command }, "cm");
  }
  const view = new InspectorView();
  const theme = { fg: (_token: string, value: string) => value, bold: (value: string) => value } as Theme;
  const render = withCodemodeResult({ renderResult: () => new Text("native output", 0, 0) }, calls, view).renderResult!;
  const ctx = {
    toolCallId: "cm", state: {}, args: {}, argsComplete: true, cwd: process.cwd(),
    expanded: false, outputPad: 1, isError: false, isPartial: false, showImages: false,
    lastComponent: undefined, executionStarted: true, durationMs: undefined,
    keyText: () => "", keyHint: () => "", invalidate() {},
  };
  const panel = render({ content: [], details: {} }, { expanded: false, isPartial: false }, theme, ctx);
  for (const width of [60, 80, 160]) {
    const rows = panel.render(width);
    assert.ok(rows.every((line) => visibleWidth(line) <= width));
    const content = rows.map((line) => line.trim());
    assert.equal(content.filter((line) => line === "done").length, 2);
    assert.ok(content.includes("which node"));
    assert.ok(content.includes("node --version"));
  }
  view.view = "plain";
  const raw = render({ content: [], details: {} }, { expanded: false, isPartial: false }, theme, { ...ctx, lastComponent: panel }).render(2000);
  const commands = raw.map((line) => line.trim()).filter((line) => line.startsWith('"command":'));
  assert.deepEqual(commands.map((line) => JSON.parse(`{${line}}`).command), [ghosttyLoop, gitLoop, simpleChain]);
});

test("delegates script output without mutating native details or exporting live cached arguments", () => {
  const calls = new CodemodeCalls();
  start(calls, "cm", "codemode", {});
  start(calls, "cm/1", "bash", { command: "live-only-marker" }, "cm");
  const view = new InspectorView();
  const theme = { fg: (_token: string, value: string) => value, bold: (value: string) => value } as Theme;
  const nativeCall = Object.freeze({ id: "cm/1", name: "bash", args: "preview", status: "ok" });
  const details = Object.freeze({ calls: Object.freeze([nativeCall]), fullOutputPath: "/tmp/output" });
  const content = [{ type: "text" as const, text: "script output" }];
  const result = Object.freeze({ details, content });
  const renderResult: NonNullable<ToolRenderers["renderResult"]> = (resultArg) => {
    assert.equal(resultArg.content, content);
    assert.equal(resultArg.details?.fullOutputPath, "/tmp/output");
    return new Text(String(resultArg.details.calls.length) + " script output", 0, 0);
  };
  const inspectResult = withCodemodeResult({ renderResult }, calls, view).renderResult!;
  const ctx = {
    toolCallId: "cm", state: {}, args: {}, argsComplete: true, cwd: process.cwd(),
    expanded: false, outputPad: 1, isError: false, isPartial: false, showImages: false,
    lastComponent: undefined, executionStarted: true, durationMs: undefined,
    keyText: () => "", keyHint: () => "", invalidate() {},
  };
  const options = { expanded: false, isPartial: false };
  const plain = inspectResult(result, options, theme, ctx).render(60).join("\n");
  assert.match(plain, /live-only-marker/);
  assert.match(plain, /0 script output/);
  assert.equal(details.calls.length, 1);
  view.excludedTools.add("codemode");
  const excluded = inspectResult(result, options, theme, ctx).render(60).join("\n");
  assert.doesNotMatch(excluded, /live-only-marker/);
  assert.match(excluded, /1 script output/);
  view.view = "plain";
  const includedPlain = inspectResult(result, options, theme, ctx).render(60).join("\n");
  assert.match(includedPlain, /live-only-marker/);
  const exportResult = { ...result, isError: false };
  const exported = inspectResult(exportResult, options, theme, ctx).render(60).join("\n");
  assert.doesNotMatch(exported, /live-only-marker/);
  assert.match(exported, /1 script output/);
});
