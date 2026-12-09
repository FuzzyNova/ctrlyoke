/** Decode Git's C-quoted path form, including UTF-8 bytes written as octal. */
export function decodeGitPath(p: string): string {
  if (p.length < 2 || p[0] !== '"' || p[p.length - 1] !== '"') return p;

  const bytes: number[] = [];
  for (let index = 1; index < p.length - 1; index++) {
    const character = String.fromCodePoint(p.codePointAt(index) ?? 0);
    if (character !== "\\") {
      bytes.push(...Buffer.from(character, "utf8"));
      if (character.length === 2) index++;
      continue;
    }

    const escaped = p[++index] ?? "";
    const simpleEscapes: Record<string, number> = {
      a: 0x07,
      b: 0x08,
      t: 0x09,
      n: 0x0a,
      v: 0x0b,
      f: 0x0c,
      r: 0x0d,
      "\\": 0x5c,
      '"': 0x22,
    };
    if (Object.prototype.hasOwnProperty.call(simpleEscapes, escaped)) {
      bytes.push(simpleEscapes[escaped] ?? 0);
      continue;
    }
    if (/[0-7]/.test(escaped)) {
      let octal = escaped;
      for (
        let count = 1;
        count < 3 && /[0-7]/.test(p[index + 1] ?? "");
        count++
      )
        octal += p[++index] ?? "";
      bytes.push(Number.parseInt(octal, 8));
      continue;
    }
    bytes.push(...Buffer.from(escaped, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}
