import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBashAnalyzer, type BashSpan } from "../src/bash-parse.js";
import { renderBashCommand } from "../src/shell-format.js";
import { diagnosticPipeline, licenseLookup } from "./fixtures/bash-formatting.js";

const analyzer = loadBashAnalyzer();

test("finds screenshot command separators and keeps shell words and redirects intact", async () => {
  const analyze = await analyzer;
  assert.ok(analyze);
  for (const [source, operators, protectedSpans] of [
    [diagnosticPipeline, ["|", "|", "|", ";"], ["2>&1", '"EXIT=${PIPESTATUS[0]}"']],
    [licenseLookup, ["&&", "|", ";", ";", "|", ";", ";", "|"],
      ["~/.cargo/registry/src/*/toml_edit-*/Cargo.toml", "2>/dev/null", "2>&1"]],
  ] as const) {
    const spans: readonly BashSpan[] | undefined = analyze(source);
    assert.ok(spans);
    assert.deepEqual(spans.filter((span) => span.kind !== "word").map(({ kind }) => kind), operators);
    const words = spans.map(({ start, end }) => source.slice(start, end));
    for (const value of protectedSpans) assert.ok(words.includes(value), value);
    assert.ok(analyze(source) === spans, "cached independently of render width");
    analyze.clearCache();
    assert.ok(analyze(source) !== spans, "the cache can be cleared at session shutdown");
  }
});

test("identifies a loop header, body boundaries, and following commands", async () => {
  const analyze = await analyzer;
  assert.ok(analyze);
  const source = `for i in 'é; x' b; do printf '%s' "$i" | cat; done; echo after`;
  const spans = analyze(source);
  assert.deepEqual(spans?.map(({ kind, start, end }) => [kind, source.slice(start, end)]), [
    ["loop-header", "for i in 'é; x' b; do"], ["word", "printf"], ["word", "'%s'"],
    ["word", '"$i"'], ["|", "|"], ["word", "cat"], [";", ";"],
    ["loop-done", "done"], [";", ";"], ["word", "echo"], ["word", "after"],
  ]);
});

test("uses source offsets even after Unicode and ignores quoted fake separators", async () => {
  const analyze = await analyzer;
  assert.ok(analyze);
  const source = `printf '%s' 'é界👋 ; | &&' "$HOME" | cat || echo done`;
  const spans = analyze(source);
  assert.deepEqual(spans?.map(({ start, end }) => source.slice(start, end)),
    ["printf", "'%s'", "'é界👋 ; | &&'", '"$HOME"', "|", "cat", "||", "echo", "done"]);
});

test("declines incomplete, line-sensitive, compound, comment and large input", async () => {
  const analyze = await analyzer;
  assert.ok(analyze);
  for (const source of [
    'echo "unfinished', 'echo foo |', 'echo "$LINENO"; true', 'echo "${BASH_LINENO[0]}"',
    'true && if false; then echo ignored; fi', 'echo ok # fake | command', "cat <<EOF\nhi\nEOF",
    "echo " + "x".repeat(17 * 1024),
  ]) assert.equal(analyze(source), undefined, source.slice(0, 100));
  assert.ok(analyze("printf '%s' '$LINENO'"));
});

test("without a working parser, Bash still gets indented visual wraps", async () => {
  assert.equal(await loadBashAnalyzer(new URL("./does-not-exist.wasm", import.meta.url)), undefined);
  // The formatter hasn't been initialized in this test file.
  const command = 'echo ' + 'argument '.repeat(12) + '| cat';
  const display = renderBashCommand(command, (_token, value) => value, { width: 60, indent: 4 });
  assert.match(display, /\n +↳ /);
  assert.doesNotMatch(display, /\\\n/);
});
