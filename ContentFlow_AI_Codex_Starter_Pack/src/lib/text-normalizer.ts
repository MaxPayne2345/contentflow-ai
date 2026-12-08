export function normalizeText(input: string): string {
  const lines = input
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    .normalize("NFC")
    .split("\n")
    .map((line) => {
      if (/^[ \t]*$/.test(line)) {
        return "";
      }

      const indentation = line.match(/^[ \t]*/)?.[0] ?? "";
      const content = line
        .slice(indentation.length)
        .replace(/[ \t]+/g, " ")
        .replace(/ +$/g, "");

      return indentation + content;
    });

  while (lines[0] === "") {
    lines.shift();
  }
  while (lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}
