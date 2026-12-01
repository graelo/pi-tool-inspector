import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadInspectorConfig } from "../src/config.js";

test("inspector config uses Pi project trust and falls back on invalid values", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-tool-inspector-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agentDir = join(dir, "agent");
  const cwd = join(dir, "repo");
  const global = join(agentDir, "extensions/pi-tool-inspector/config.json");
  const project = join(cwd, ".pi/extensions/pi-tool-inspector/config.json");
  const write = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  };
  mkdirSync(join(cwd, ".git"), { recursive: true });
  const load = (trusted: boolean) => loadInspectorConfig({ cwd, isProjectTrusted: () => trusted }, { agentDir });
  assert.deepEqual(load(true), { theme: "pi", excludedTools: ["read", "edit", "grep"], diagnostics: [] });
  write(global, { theme: "solarized-light" });
  write(project, { theme: "solarized-dark" });
  assert.equal(load(false).theme, "solarized-light");
  assert.equal(load(true).theme, "solarized-dark");
  write(project, { theme: 42 });
  assert.equal(load(true).theme, "pi");
  assert.match(load(true).diagnostics[0], /non-empty string/);
  write(project, { theme: "solarized-light", excludedTools: [" custom ", "todo_edit"] });
  assert.deepEqual(load(true).excludedTools, ["custom", "todo_edit"]);
  write(project, { excludedTools: [] });
  assert.deepEqual(load(true).excludedTools, []);
  write(project, { theme: "solarized-light", excludedTools: [42] });
  assert.equal(load(true).theme, "solarized-light");
  assert.deepEqual(load(true).excludedTools, ["read", "edit", "grep"]);
  assert.match(load(true).diagnostics[0], /excludedTools/);
});
