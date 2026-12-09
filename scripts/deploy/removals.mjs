import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// Rules

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const SAFE_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
// The upload skips these names, so they are never removed either.
const NOT_UPLOADED = /(?:^|\/)\.git/;

// Git

export function publicFiles(commit, cwd = process.cwd()) {
  try {
    execFileSync("git", ["cat-file", "-e", `${commit}^{commit}`], { cwd, stdio: "ignore" });
  } catch {
    return null;
  }
  const listing = execFileSync("git", ["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit, "--", "public/"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return listing
    .split("\0")
    .filter(Boolean)
    .map((file) => file.slice("public/".length));
}

// Removals

function directoriesOf(files) {
  const directories = new Set();
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join("/"));
  }
  return directories;
}

// Paths that still exist in another letter case are kept, so that a server with case-insensitive names keeps the current file.
export function removals(before, after) {
  const uploaded = before.filter((file) => !NOT_UPLOADED.test(file));
  const current = new Set(after);
  const present = new Set([...after, ...directoriesOf(after)].map((p) => p.toLowerCase()));
  const files = [];
  const skipped = [];
  for (const file of uploaded) {
    if (current.has(file)) continue;
    if (!SAFE_PATH.test(file)) skipped.push(`${file}: the name has characters outside A-Z, a-z, 0-9, ".", "_" and "-"`);
    else if (present.has(file.toLowerCase())) skipped.push(`${file}: it still exists as a folder or with different letter case`);
    else files.push(file);
  }
  const directories = [...directoriesOf(uploaded)].filter((d) => SAFE_PATH.test(d) && !present.has(d.toLowerCase()));
  const depth = (directory) => directory.split("/").length;
  return { files: files.sort(), directories: directories.sort().sort((a, b) => depth(b) - depth(a)), skipped };
}

// Paths start with "./" so that lftp never reads a name as an option.
export function lftpCommands({ files, directories }) {
  return [
    ...files.map((file) => `rm "./${file}" || echo "::warning::Could not remove ${file}"`),
    ...directories.map((directory) => `rmdir -f "./${directory}"`),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

// Log

// Names that fail the check may contain line breaks, which must not start a new workflow command.
export function workflowMessage(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

// Plan

export function plan(since, cwd = process.cwd()) {
  const none = { files: [], directories: [], skipped: [] };
  if (!since) return { ...none, messages: ["No earlier successful deploy, so nothing is removed."] };
  if (!COMMIT.test(since)) throw new Error(`"${since}" is not a commit hash`);
  const before = publicFiles(since, cwd);
  if (!before) return { ...none, messages: [`::warning::Commit ${since} of the last successful deploy is not in this repository, so nothing is removed.`] };
  const result = removals(before, publicFiles("HEAD", cwd));
  const short = since.slice(0, 7);
  const messages = [
    ...result.skipped.map((reason) => `::warning::Not removed: ${workflowMessage(reason)}`),
    result.files.length || result.directories.length
      ? `Removing ${result.files.length} file(s) and ${result.directories.length} folder(s) that were deleted from public/ since ${short}:`
      : `Nothing was deleted from public/ since ${short}.`,
    ...result.files.map((file) => `  ${file}`),
    ...result.directories.map((directory) => `  ${directory}/`),
  ];
  return { ...result, messages };
}

// Main

function main() {
  const { values } = parseArgs({ options: { since: { type: "string", default: "" }, output: { type: "string" } } });
  if (!values.output) throw new Error("--output <file> is required");
  const result = plan(values.since);
  fs.writeFileSync(values.output, lftpCommands(result));
  for (const message of result.messages) console.log(message);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
