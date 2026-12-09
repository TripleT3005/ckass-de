import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { lftpCommands, plan, publicFiles, removals, workflowMessage } from "../removals.mjs";

// Helpers

const SCRIPT = fileURLToPath(new URL("../removals.mjs", import.meta.url));

// A repository that ignores the user's Git configuration, so that hooks, signing or line ending settings cannot change the commits.
function testRepository() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "removals-"));
  const config = path.join(dir, "empty.gitconfig");
  fs.writeFileSync(config, "");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const repo = path.join(dir, "repo");
  const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  fs.mkdirSync(repo);
  git("init", "-q", "-b", "main");
  const commit = (files) => {
    fs.rmSync(path.join(repo, "public"), { recursive: true, force: true });
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), content);
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "state");
    return git("rev-parse", "HEAD");
  };
  return { repo, commit, env, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Removal list

test("files deleted from public are removed, files still there are kept", () => {
  const before = ["index.html", "a/x.png", "a/y.png", "old/en/index.html", "old/de/index.html", "old/assets/icons/icon.svg"];
  const after = ["index.html", "a/z.png", "new/index.html"];
  assert.deepEqual(removals(before, after), {
    files: ["a/x.png", "a/y.png", "old/assets/icons/icon.svg", "old/de/index.html", "old/en/index.html"],
    directories: ["old/assets/icons", "old/assets", "old/de", "old/en", "old"],
    skipped: [],
  });
});

test("nothing is removed when public did not lose any file", () => {
  const files = ["index.html", "a/x.png"];
  assert.deepEqual(removals(files, [...files, "b/new.png"]), { files: [], directories: [], skipped: [] });
});

test("a path that still exists with different letter case or as a folder is kept", () => {
  const { files, directories, skipped } = removals(["Logo.PNG", "Docs/a.html", "page"], ["logo.png", "docs/a.html", "page/index.html"]);
  assert.deepEqual(files, []);
  assert.deepEqual(directories, []);
  assert.equal(skipped.length, 3);
  assert.match(skipped.join("\n"), /Logo\.PNG: .*letter case/);
});

test("names the upload skips are never removed", () => {
  assert.deepEqual(removals([".gitkeep", "a/.gitignore", ".github/x.yml", "a/b.png"], []), { files: ["a/b.png"], directories: ["a"], skipped: [] });
});

test("names with unexpected characters are reported instead of removed", () => {
  const { files, directories, skipped } = removals(["my file.png", 'quote".png', "star*.png", "ok.png"], []);
  assert.deepEqual(files, ["ok.png"]);
  assert.deepEqual(directories, []);
  assert.equal(skipped.length, 3);
});

test("a name with line breaks cannot start a new workflow command in the log", () => {
  const { skipped } = removals(["a\n::error::x%.png"], []);
  assert.equal(workflowMessage(skipped[0]).includes("\n"), false);
  assert.match(workflowMessage(skipped[0]), /^a%0A::error::x%25\.png: /);
  assert.equal(workflowMessage("a\r\nb"), "a%0D%0Ab");
});

test("lftp commands remove files with a warning on failure and folders only when empty", () => {
  assert.equal(
    lftpCommands({ files: ["a/x.png", "-r"], directories: ["a"] }),
    'rm "./a/x.png" || echo "::warning::Could not remove a/x.png"\nrm "./-r" || echo "::warning::Could not remove -r"\nrmdir -f "./a"\n',
  );
  assert.equal(lftpCommands({ files: [], directories: [] }), "");
});

// Git history

test("the removal list compares public at the last deployed commit with the current one", () => {
  const { repo, commit, remove } = testRepository();
  const deployed = commit({ "README.md": "x", "public/index.html": "a", "public/old/index.html": "b", "public/a/x.png": "c" });
  commit({ "README.md": "y", "public/index.html": "a2", "public/a/z.png": "c", "public/new/index.html": "d" });
  assert.deepEqual(publicFiles(deployed, repo).sort(), ["a/x.png", "index.html", "old/index.html"]);
  const result = plan(deployed, repo);
  assert.deepEqual(result.files, ["a/x.png", "old/index.html"]);
  assert.deepEqual(result.directories, ["old"]);
  assert.match(result.messages.join("\n"), /Removing 2 file\(s\) and 1 folder\(s\)/);
  remove();
});

test("without an earlier deploy or with an unknown commit nothing is removed", () => {
  const { repo, commit, remove } = testRepository();
  commit({ "public/index.html": "a" });
  const first = plan("", repo);
  assert.deepEqual([first.files, first.directories], [[], []]);
  assert.match(first.messages.join(), /No earlier successful deploy/);
  const unknown = plan("0".repeat(40), repo);
  assert.deepEqual([unknown.files, unknown.directories], [[], []]);
  assert.match(unknown.messages.join(), /^::warning::.*not in this repository/);
  assert.throws(() => plan("--output=x", repo), /not a commit hash/);
  remove();
});

test("the command line writes the lftp commands to the output file", () => {
  const { repo, commit, env, remove } = testRepository();
  const deployed = commit({ "public/index.html": "a", "public/old.png": "b" });
  commit({ "public/index.html": "a" });
  const output = path.join(repo, "..", "removals.lftp");
  const run = spawnSync(process.execPath, [SCRIPT, "--since", deployed, "--output", output], { cwd: repo, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(output, "utf8"), 'rm "./old.png" || echo "::warning::Could not remove old.png"\n');
  assert.match(run.stdout, /old\.png/);
  const first = spawnSync(process.execPath, [SCRIPT, "--since", "", "--output", output], { cwd: repo, env, encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(output, "utf8"), "");
  remove();
});
