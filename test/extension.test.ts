import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, Theme, ToolRendererResolver, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import inspector from "../src/index.js";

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
  inspector(pi);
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
