// Generate an offline session for manually checking Pi transcript rendering.
// This is saved history only: none of these tool calls execute.
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { diagnosticPipeline, licenseLookup } from "./bash-formatting.ts";

const path = process.argv[2];
if (!path) throw new Error("Usage: node test/fixtures/make-replay.mjs <output.jsonl>");
const time = Date.now();
const timestamp = new Date(time).toISOString();
const entries = [{ type: "session", version: 3, id: randomUUID(), timestamp, cwd: process.cwd() }];
let parentId = null;
function message(value) {
  const id = entries.length.toString(16).padStart(8, "0");
  entries.push({ type: "message", id, parentId, timestamp, message: { ...value, timestamp: time } });
  parentId = id;
}
const text = (value) => ({ type: "text", text: value });
const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const result = (toolCallId, toolName, content, extra) => message({
  role: "toolResult", toolCallId, toolName, content, isError: false, ...extra,
});
const usage = {
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
message({ role: "user", content: [text("Offline inspector replay")] });
message({
  role: "assistant", api: "openai-completions", provider: "openai", model: "gpt-4o", usage, stopReason: "toolUse",
  content: [
    call("b1", "bash", { command: diagnosticPipeline, timeout: 0 }),
    call("b2", "bash", { command: 'printf "line=%s\\n" "$LINENO" ' + 'argument '.repeat(14) + 'end' }),
    call("m1", "mcp__test__search", { q: "structured-MCP-marker", options: { limit: 6, labels: ["one", "two"] } }),
    call("c1", "codemode", { code: `const x = await tools.bash(${JSON.stringify({ command: licenseLookup })});\ntext(x);` }),
  ],
});
result("b1", "bash", [text("bash-output-marker")]);
result("b2", "bash", [text("bash-output-marker")]);
result("m1", "mcp__test__search", [text("mcp-output-marker")]);
result("c1", "codemode", [text("Script completed\nWall time 0.1 seconds\nOutput:\n"), text("script-output-marker")], {
  details: { calls: [
    { id: "c1/1", name: "bash", status: "ok", args: "not-the-full-value...", durationMs: 2 },
    { id: "c1/2", name: "read", status: "error", args: '{"path":"partial...', error: "missing marker" },
  ] },
  nestedCalls: { calls: [
    { id: "c1/1", name: "bash", status: "ok", arguments: { command: licenseLookup } },
    { id: "c1/2", name: "read", status: "error", argumentsBytes: 9000 },
  ], complete: false },
});
writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n", { flag: "wx" });
