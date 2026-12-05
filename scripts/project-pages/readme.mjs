import { ATX, inlineText } from "./markdown.mjs";

// Code blocks

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function codeBlockLines(lines) {
  const code = new Set();
  let fence = null;
  lines.forEach((line, i) => {
    const f = FENCE.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null;
      code.add(i);
    } else if (fence) {
      code.add(i);
    }
  });
  return code;
}

// Skip markers

const SKIP_START = /^\s*<!--\s*web:skip\s*-->\s*$/;
const SKIP_END = /^\s*<!--\s*\/web:skip\s*-->\s*$/;

export function findSkippedLines(lines) {
  const skipped = new Set();
  const code = codeBlockLines(lines);
  let start = -1;
  lines.forEach((line, i) => {
    if (code.has(i)) {
      if (start >= 0) skipped.add(i);
      return;
    }
    if (SKIP_START.test(line)) {
      if (start >= 0) throw new Error(`README.md:${i + 1}: nested <!-- web:skip --> (previous one opened on line ${start + 1})`);
      start = i;
    } else if (SKIP_END.test(line)) {
      if (start < 0) throw new Error(`README.md:${i + 1}: <!-- /web:skip --> without matching <!-- web:skip -->`);
      for (let k = start; k <= i; k++) skipped.add(k);
      start = -1;
    } else if (start >= 0) {
      skipped.add(i);
    }
  });
  if (start >= 0) throw new Error(`README.md:${start + 1}: <!-- web:skip --> is never closed with <!-- /web:skip -->`);
  return skipped;
}

// Heading anchors

export function githubSlug(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

export function headingIds(lines) {
  const ids = new Map();
  const seen = new Map();
  const code = codeBlockLines(lines);
  lines.forEach((line, i) => {
    if (code.has(i)) return;
    const m = ATX.exec(line);
    if (!m) return;
    const base = githubSlug(inlineText(m[2] ?? "", false));
    let id = base;
    let count = seen.get(base) ?? 0;
    while (seen.has(id)) id = `${base}-${++count}`;
    seen.set(base, count);
    seen.set(id, 0);
    ids.set(i, id);
  });
  return ids;
}
