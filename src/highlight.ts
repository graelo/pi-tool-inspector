import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import hljs from "highlight.js";

const TOKENS: Readonly<Record<string, ThemeColor>> = {
  keyword: "syntaxKeyword", name: "syntaxKeyword",
  built_in: "syntaxType", type: "syntaxType", class: "syntaxType",
  literal: "syntaxNumber", number: "syntaxNumber",
  string: "syntaxString", regexp: "syntaxString",
  comment: "syntaxComment", doctag: "syntaxComment", meta: "syntaxComment",
  title: "syntaxFunction", function: "syntaxFunction",
  attr: "syntaxVariable", attribute: "syntaxVariable", variable: "syntaxVariable", params: "syntaxVariable",
  operator: "syntaxOperator", punctuation: "syntaxPunctuation", tag: "syntaxPunctuation",
  subst: "text",
};

// Slots in a terminal configured with the Solarized ANSI palette. Keep these
// indexed even on truecolor terminals: RGB would bypass the user's palette.
const SOLARIZED = {
  syntaxKeyword: 2,    // green
  syntaxType: 3,       // yellow
  syntaxNumber: 5,     // magenta
  syntaxString: 6,     // cyan
  syntaxFunction: 4,   // blue
  syntaxVariable: 4,   // blue
  syntaxOperator: 13,  // violet
  toolTitle: 4,
  success: 2,
  warning: 3,
  error: 1,
} as const;

const solarizedPalette = (light: boolean): Partial<Record<ThemeColor, number>> => ({
  ...SOLARIZED,
  text: light ? 10 : 14, // base01 / base1
  syntaxPunctuation: light ? 10 : 14,
  syntaxComment: light ? 11 : 12, // base00 / base0
  muted: light ? 11 : 12,
  dim: light ? 11 : 12,
});

export type Colorize = (token: ThemeColor, value: string) => string;

/** Color inspector text without changing Pi's active theme or tool backgrounds. */
export function syntaxColors(host: Theme, choice: string, override?: Theme): Colorize {
  if (choice !== "solarized-light" && choice !== "solarized-dark") {
    return (token, value) => (override ?? host).fg(token, value);
  }
  const palette = solarizedPalette(choice === "solarized-light");
  const ansi = new Map(Object.entries(palette).map(([token, slot]) => [
    token,
    `\x1b[${slot < 8 ? 30 + slot : 90 + slot - 8}m`,
  ]));
  return (token, value) => {
    const prefix = ansi.get(token);
    return prefix && value ? `${prefix}${value}\x1b[39m` : host.fg(token, value);
  };
}

// Treat arguments as untrusted text, not ANSI instructions. Leave newlines for source layout.
export function escapeControls(value: string): string {
  return value.replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/g,
    (char) => char === "\t" ? "\\t" : char === "\r" ? "\\r" : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'",
};

// Only interpret the spans and entities emitted by highlight.js, never input HTML.
export function syntaxHighlight(code: string, language: string, color: Colorize): string {
  const source = escapeControls(code);
  const paint = (token: ThemeColor, value: string) => value.split("\n")
    .map((line) => line ? color(token, line) : line).join("\n");
  // Avoid expensive grammar passes over large payloads, but never drop their text.
  if (source.length > 64 * 1024 || !hljs.getLanguage(language)) return paint("text", source);
  try {
    const { value } = hljs.highlight(source, { language, ignoreIllegals: true });
    const scopes: Array<ThemeColor | undefined> = [];
    let rendered = "";
    let reconstructed = "";
    const chunks = /<span class="([^"\n]*)">|<\/span>|([^<]+)|</g;
    for (const match of value.matchAll(chunks)) {
      if (match[1] !== undefined) {
        const scope = match[1].split(" ").find((name) => name.startsWith("hljs-"));
        const name = scope?.slice(5).split(".")[0];
        scopes.push(name && Object.hasOwn(TOKENS, name) ? TOKENS[name] : undefined);
      } else if (match[0] === "</span>") {
        scopes.pop();
      } else {
        const text = match[0].replace(/&(?:amp|lt|gt|quot|#x27);/g, (entity) => ENTITIES[entity]);
        reconstructed += text;
        let token: ThemeColor = "text";
        for (let i = scopes.length - 1; i >= 0; i--) {
          const scope = scopes[i];
          if (scope) { token = scope; break; }
        }
        rendered += paint(token, text);
      }
    }
    // If a grammar or encoder produces an unexpected representation, prefer exact plain text.
    if (reconstructed === source) return rendered;
  } catch {
    // Render intact source even if the highlighter fails.
  }
  return paint("text", source);
}
