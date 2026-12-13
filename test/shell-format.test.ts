import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { before, test } from "node:test";
import { Language, Parser, type Node } from "web-tree-sitter";
import { formatBashCommand, initializeBashFormatter } from "../src/shell-format.js";
import { diagnosticPipeline, licenseLookup } from "./fixtures/bash-formatting.js";
import { ghosttyLoop, gitLoop, simpleChain } from "./fixtures/bash-loops.js";

let parser: Parser;
before(async () => {
  await initializeBashFormatter();
  await Parser.init();
  parser = new Parser();
  parser.setLanguage(await Language.load(await readFile(new URL("../src/vendor/tree-sitter-bash.wasm", import.meta.url))));
});

// Compare syntax and leaf text while ignoring only command-separator tokens.
// This also verifies that quoted words and redirects survive the layout.
function syntaxShape(source: string): unknown {
  const tree = parser.parse(source)!;
  try {
    function shape(node: Node): unknown {
      const children = node.children.filter((child) => child.type !== ";");
      return children.length ? [node.type, children.map(shape)] : [node.type, node.text];
    }
    return shape(tree.rootNode);
  } finally { tree.delete(); }
}

function assertPreserved(command: string): string {
  const formatted = formatBashCommand(command);
  assert.notEqual(formatted, command);
  assert.equal(spawnSync("bash", ["-n"], { input: formatted }).status, 0);
  assert.deepEqual(syntaxShape(formatted), syntaxShape(command));
  return formatted;
}

test("formats semicolon-separated commands, pipelines, and quoted variables", () => {
  const command = 'p="$HOME/.dotai/pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent"; rg -n --glob \'!*.map\' \'totalFromProvider|sumUsage|addUsage\' "$p/dist/extensions/codemode" | head -30; rg -n --glob \'!*.map\' \'executeTool:|parentToolCallId|nested tool depth\' "$p/dist/core/agent-session.js" "$p/dist/core/extensions" | head -30; npm view @earendil-works/pi-coding-agent@1.7.0 engines --json; ls -la "$HOME/.config/pi/agent/git/github.com/graelo/pi-model-discovery"';
  const formatted = assertPreserved(command);
  assert.match(formatted, /\nrg/);
  assert.match(formatted, /\\\n  \| head/);
  assert.match(formatted, /\nnpm/);
  for (const quoted of ['"$HOME/.dotai/pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent"', "'totalFromProvider|sumUsage|addUsage'", '"$p/dist/extensions/codemode"']) {
    assert.ok(formatted.includes(quoted));
  }
});

test("formatted pipelines and assignments have the same Bash behavior", () => {
  const command = `p='alpha beta'; printf '%s\\n' "$p" 'literal ; | && $HOME' | tr a-z A-Z; printf '%s\\n' "$HOME/$p" 'more text to make this command longer than eighty characters' && printf '%s\\n' done`;
  const formatted = assertPreserved(command);
  const original = spawnSync("bash", ["-c", command], { encoding: "utf8" });
  const display = spawnSync("bash", ["-c", formatted], { encoding: "utf8" });
  assert.equal(original.status, 0);
  assert.deepEqual([display.status, display.stdout, display.stderr], [original.status, original.stdout, original.stderr]);
});

test("formatted redirects, short-circuiting, and pipeline status match Bash behavior", () => {
  const command = 'false && printf x 2>/dev/null | wc -c; printf \'%s\\n\' \'é|not a pipe\' 2>&1 | tr a-z A-Z; printf \'right=%s\\n\' "${PIPESTATUS[1]}"';
  const run = (input: string) => {
    const { status, stdout, stderr } = spawnSync("bash", ["-c", input], { encoding: "utf8" });
    return { status, stdout, stderr };
  };
  assert.deepEqual(run(assertPreserved(command)), run(command));
});

test("recognizes quoted simple variable names without touching quoted text", () => {
  for (const quoted of ['"$HOME/path"', '"$p/file"', '"$_private123/$OTHER"', "'$HOME | ;'", String.raw`$'a\'b;|\\c'`]) {
    const command = `printf '%s' ${quoted} ${"word ".repeat(18)}end`;
    assert.ok(assertPreserved(command).includes(quoted), quoted);
  }
});

test("format real commands without splitting protected Bash text", () => {
  const suffix = " word".repeat(20);
  for (const value of ['"$(printf value)"', '"${HOME:-fallback}"', '"$?"', '"$1"',
    '"`printf value`"', String.raw`"escaped \" quote"`, '$HOME', 'foo\\ bar', 'foo>file', '2> file']) {
    const source = `echo ${value}${suffix}`;
    assert.ok(assertPreserved(source).includes(value), value);
  }
  assert.match(assertPreserved('printf a|cat;printf b&&printf c||printf d'), /\\\n  \|cat\nprintf b\\\n  &&printf c\\\n  \|\|printf d/);
  assert.match(formatBashCommand('echo foo |& cat'), /\\\n  \|& cat/);
});

test("ambiguous, malformed, or line-sensitive layout falls back unchanged", () => {
  const suffix = " word".repeat(20);
  const cases = [
    '"unterminated', "$'unterminated\\'", 'foo &&& bar', 'foo ;; bar', 'foo # comment',
    'foo ; | bar', 'foo | ; bar', 'foo && ; bar',
  ];
  for (const value of cases) {
    const command = `echo ${value}${suffix}`;
    assert.equal(formatBashCommand(command), command, value);
  }
  for (const command of [`echo foo\necho${suffix}`, `echo\tfoo${suffix}`, `echo foo\r${suffix}`]) {
    assert.equal(formatBashCommand(command), command);
  }
});

test("does not insert physical lines around source-sensitive variable expansions", () => {
  const suffix = " word".repeat(20);
  const command = `:; printf '%s\\n' "$LINENO"; :${suffix}`;
  const formatted = formatBashCommand(command, { width: 60, indent: 4 });
  assert.equal(formatted, command);
  assert.equal(spawnSync("bash", ["-c", formatted], { encoding: "utf8" }).stdout, "1\n");
  for (const value of ['"$BASH_LINENO"', '"$BASH_COMMAND"', '"$((LINENO+1))"', '"${arr[LINENO+1]}"']) {
    const source = `printf '%s' ${value}${suffix}`;
    assert.equal(formatBashCommand(source), source);
  }
  assertPreserved(`printf '%s' '$LINENO' "$LINENO_SUFFIX"${suffix}`);
});

test("unsupported compound commands fall back, but keyword arguments still wrap", () => {
  const text = "long argument ".repeat(7).trimEnd();
  for (const command of [
    `if true; then printf '%s' '${text}'; fi`,
    `:; for i in '${text}'; do if true; then printf '%s' "$i"; fi; done`,
    `true && while false; do printf '%s' '${text}'; done`,
    `: | time printf '%s' '${text}'`,
  ]) {
    assert.equal(spawnSync("bash", ["-n"], { input: command }).status, 0);
    assert.equal(formatBashCommand(command), command);
  }
  assertPreserved(`printf '%s' if then fi for do done '${text}'`);
});

test("keeps operators with neighboring words even at a narrow width", () => {
  const command = `echo alpha ; printf '%s' 'a b c d e f g h' | cat && printf '%s' last`;
  const formatted = formatBashCommand(command, { width: 20, indent: 4 });
  assert.notEqual(formatted, command);
  assert.equal(spawnSync("bash", ["-n"], { input: formatted }).status, 0);
  assert.match(formatted, /alpha\nprintf/);
  assert.match(formatted, /\\\n  \| cat/);
  assert.match(formatted, /\\\n  && printf/);
});

test("formats the reported loops and simple chain at shell boundaries", () => {
  assert.equal(formatBashCommand(simpleChain), [
    "test -d node_modules \\", "  && echo 'dependencies installed' \\",
    "  || echo 'dependencies missing'", "git status --short", "which node", "node --version",
  ].join("\n"));
  for (const command of [ghosttyLoop, gitLoop]) {
    for (const width of [60, 80, 160]) {
      const formatted = formatBashCommand(command, { width, indent: 4 });
      assert.match(formatted, /^for .*; do\n  /);
      assert.match(formatted, /\ndone\n/);
      assert.doesNotMatch(formatted, /; \\\n/);
      assert.equal(spawnSync("bash", ["-n"], { input: formatted }).status, 0);
      assert.deepEqual(syntaxShape(formatted), syntaxShape(command));
    }
  }
  assert.match(formatBashCommand(ghosttyLoop), /\ndone\necho ====/);
  assert.match(formatBashCommand(gitLoop), /\ndone\nls -la/);
});

test("formatted loops preserve output, status, quoting, and control flow", () => {
  const commands = [
    `for i in 'a b' c; do printf '<%s>\\n' "$i"; false || printf ok; done; printf 'after=%s\\n' "$?"`,
    `for i in 1 2; do value="$i"; printf '%s\\n' "$value" | tr 12 ab; printf 'pipe=%s\\n' "${"${PIPESTATUS[0]}"}"; done; false`,
    `printf 'before\\n'; for i in x y; do printf '%s' "$i"; done; printf 'after\\n'`,
  ];
  const run = (input: string) => {
    const { status, stdout, stderr } = spawnSync("bash", ["--noprofile", "--norc", "-c", input], { encoding: "utf8" });
    return { status, stdout, stderr };
  };
  for (const command of commands) {
    const formatted = formatBashCommand(command, { width: 50, indent: 4 });
    assert.notEqual(formatted, command);
    assert.equal(spawnSync("bash", ["-n"], { input: formatted }).status, 0);
    assert.deepEqual(run(formatted), run(command));
  }
});

test("parse-sensitive and unsupported loop forms retain their original source", () => {
  for (const command of [
    `alias x='echo yes'; x`, `shopt -s expand_aliases; echo ok`, `eval 'echo ok'; echo done`,
    `"alias" x='echo yes'; x`, `$builtin x='echo yes'; x`, `\\alias x='echo yes'; x`,
    `trap 'echo "$LINENO"' DEBUG; echo ok`, `source /dev/null; echo done`,
    `for i in a b; do echo "$LINENO"; done; echo after`,
    `for i in a b; do for j in c d; do echo "$j"; done; done`,
    `for i in a b; do echo "$i"; done >output`,
    `for i in a b; do echo "$i"; done && echo after`,
    `for i in a b; do echo "$i"; done # comment`,
    `for i in a b; do echo "$i"; done\necho after`,
  ]) assert.equal(formatBashCommand(command), command, command);
});

test("quoted operators are not parsed as command separators", () => {
  const command = `printf '%s' 'first ; second | third && fourth' "literal ; | &&" ${"argument ".repeat(12)}done`;
  const formatted = assertPreserved(command);
  assert.ok(formatted.includes("'first ; second | third && fourth'"));
  assert.ok(formatted.includes('"literal ; | &&"'));
  assert.doesNotMatch(formatted, /\\\n  (?:\||&&)/);
});
