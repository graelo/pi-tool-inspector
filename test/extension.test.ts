import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, Theme, ToolRendererResolver, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text } from "@earendil-works/pi-tui";
import inspector from "../src/index.js";

test("excluded tools use native formatted views and session config replaces defaults", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-inspector-excluded-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".git"), { recursive: true });
  const configDir = join(dir, ".pi/extensions/pi-tool-inspector");
  mkdirSync(configDir, { recursive: true });
  let resolver: ToolRendererResolver | undefined;
  let sessionStart: ((event: unknown, ctx: unknown) => void) | undefined;
  const pi = {
    on(name: string, handler: typeof sessionStart) { if (name === "session_start") sessionStart = handler; },
    registerToolRenderer(value: ToolRendererResolver) { resolver = value; },
    registerCommand() {},
  } as unknown as ExtensionAPI;
  await inspector(pi);
  assert.ok(resolver && sessionStart);
  const native: ToolRenderers = { renderCall: () => new Text("native view", 0, 0) };
  const theme = { fg: (_token: string, value: string) => value, bold: (value: string) => value } as Theme;
  const args = { content: "expanded argument" };
  const renderContext = {
    args, toolCallId: "fixture", cwd: dir, state: {}, outputPad: 1,
    argsComplete: true, isPartial: false, expanded: false, showImages: false,
    isError: false, executionStarted: false, durationMs: undefined, lastComponent: undefined,
    keyText: () => "", keyHint: () => "", invalidate() {},
  };
  const output = (name: string, base: ToolRenderers | undefined) =>
    resolver!(name, () => base)!.renderCall!(args, theme, renderContext).render(80).map((line) => line.trimEnd()).join("\n");
  for (const name of ["read", "edit", "grep"]) {
    assert.equal(output(name, native), "native view");
  }
  assert.match(output("todo_read", native), /expanded argument/);
  assert.match(output("bash", native), /expanded argument/);
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ excludedTools: ["bash", "codemode", "todo_read"] }));
  await sessionStart({}, {
    mode: "tui", cwd: dir, isProjectTrusted: () => true,
    sessionManager: { getEntries: () => [] }, ui: { notify() {} },
  });
  assert.equal(output("bash", native), "native view");
  assert.equal(output("codemode", native), "native view");
  assert.equal(output("todo_read", native), "native view");
  assert.equal(output("todo_read", undefined), "todo_read");
  assert.match(output("read", native), /expanded argument/);
});

test("the session command changes visible arguments without replacing tools or Pi's theme", async () => {
  let resolver: ToolRendererResolver | undefined;
  let runCommand: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  const notifications: string[] = [];
  const pi = {
    on() {},
    registerToolRenderer(value: ToolRendererResolver) { resolver = value; },
    registerCommand(name: string, { handler }: { handler: typeof runCommand }) {
      assert.equal(name, "tool-inspector");
      runCommand = handler;
    },
  } as unknown as ExtensionAPI;
  await inspector(pi);
  assert.ok(resolver && runCommand);
  const render = (resolver as ToolRendererResolver)("bash", () => undefined)?.renderCall;
  assert.ok(render);
  const theme = {
    fg: (_token: string, value: string) => value, bold: (value: string) => value,
  } as Theme;
  const args = { command: "echo fixture" };
  let row: ReturnType<NonNullable<ToolRenderers["renderCall"]>>;
  const renderContext = {
    args, toolCallId: "fixture", cwd: process.cwd(), state: {}, outputPad: 1,
    argsComplete: true, isPartial: false, expanded: false, showImages: false,
    isError: false, executionStarted: false, durationMs: undefined,
    keyText: () => "", keyHint: () => "",
    invalidate() { row = render(args, theme, { ...renderContext, lastComponent: row }); },
  };
  row = render(args, theme, { ...renderContext, lastComponent: undefined });
  const commandContext = {
    mode: "tui",
    ui: {
      getAllThemes: () => [{ name: "dark" }],
      select: async (_title: string, choices: string[]) => {
        assert.ok(choices.includes("solarized-light") && choices.includes("dark"));
        return "solarized-light";
      },
      notify: (message: string) => notifications.push(message),
    },
  };
  await runCommand("plain", commandContext);
  assert.match(row.render(60).join("\n"), /"command": "echo fixture"/);
  await runCommand("formatted", commandContext);
  await runCommand("theme", commandContext);
  const colored = row.render(60).join("\n");
  assert.match(colored, /\x1b\[34m/);
  assert.doesNotMatch(colored, /\x1b\[38;/);
  assert.match(stripTerminalSequences(colored), /command: *\n +echo fixture/);
  assert.deepEqual(notifications, [
    "Tool inspector: plain arguments", "Tool inspector: formatted arguments", "Tool inspector: solarized-light syntax theme",
  ]);
});
