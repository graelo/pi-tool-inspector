// Format only a deliberately small, unambiguous subset of Bash. Complex shell
// syntax is left exactly as supplied instead of attempting a partial parse.
export function formatBashCommand(command: string): string {
  if (command.length <= 80 || /[\r\n\t\\]/.test(command)) return command;
  const tokens: Array<{ start: number; end: number; operator: boolean }> = [];
  let i = 0;
  while (i < command.length) {
    if (command[i] === " ") { i++; continue; }
    const start = i;
    if (command.startsWith("&&", i)) {
      i += 2;
      if ((start && command[start - 1] !== " ") || (i < command.length && command[i] !== " ")) return command;
      tokens.push({ start, end: i, operator: true });
      continue;
    }
    while (i < command.length && command[i] !== " ") {
      const char = command[i];
      if (char === "'" || char === '"') {
        const end = command.indexOf(char, i + 1);
        if (end < 0) return command;
        // Even inside double quotes, substitutions can contain shell syntax.
        if (char === '"' && /[$`]/.test(command.slice(i + 1, end))) return command;
        i = end + 1;
      } else {
        if (/[&|;<>$`#(){}\[\]*?!~]/.test(char)) return command;
        i++;
      }
    }
    tokens.push({ start, end: i, operator: false });
  }
  if (tokens.length < 2 || tokens[0].operator || tokens[tokens.length - 1].operator) return command;
  if (tokens.some((token, index) => token.operator && tokens[index - 1]?.operator)) return command;

  let output = "";
  let previousEnd = 0;
  let column = 0;
  for (const token of tokens) {
    const gap = command.slice(previousEnd, token.start);
    const word = command.slice(token.start, token.end);
    output += gap;
    column += gap.length;
    if (previousEnd && (token.operator || column + word.length > 80)) {
      const indentation = token.operator ? "  " : "    ";
      output += `\\\n${indentation}`;
      column = indentation.length;
    }
    output += word;
    column += word.length;
    previousEnd = token.end;
  }
  return output + command.slice(previousEnd);
}
