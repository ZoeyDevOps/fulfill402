// Regression coverage for the runner itself, not just the selector. The bug this locks down: the selected
// file names were appended to the tool's arguments with no option terminator, so a changed file legitimately
// named `--foo.md` was read by Prettier as an option and the run exited 0 without checking it — a false-green
// gate that the selector tests could not see, because selection was correct and the argument list was not.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RUNNER = join(ROOT, "scripts", "ci", "changed.mjs");
const LEADING_DASH = "--leading-dash.md";

let repo;

function git(args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function runGate() {
  // The runner resolves its tools from the working directory, so the fixture carries the real pinned ones.
  return spawnSync(process.execPath, [RUNNER, "*.md", "--", "prettier", "--check"], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, FULFILL402_BASE: "origin/main" },
  });
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "f402-runner-"));
  git(["init", "-b", "main"]);
  git(["config", "user.email", "owner@example.invalid"]);
  git(["config", "user.name", "Owner"]);
  git(["config", "commit.gpgsign", "false"]);
  // node_modules is linked in below; it must never be part of the fixture's commits.
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  writeFileSync(join(repo, "readme.md"), "# Fixture\n\n- one\n");
  git(["add", "-A"]);
  git(["commit", "-m", "base"]);
  git(["update-ref", "refs/remotes/origin/main", git(["rev-parse", "HEAD"])]);
  symlinkSync(
    join(ROOT, "node_modules"),
    join(repo, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
});

after(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

test("a changed file named --leading-dash.md is checked, not read as an option", () => {
  // Prettier rewrites this list marker, so the file is rejected when it is actually checked.
  writeFileSync(join(repo, LEADING_DASH), "# Title\n\n*   an unformatted item\n");
  git(["add", "-A"]);
  git(["commit", "-m", "leading dash"]);

  const run = runGate();
  const output = `${run.stdout}${run.stderr}`;
  assert.match(output, /changed: 1 file\(s\) versus origin\/main/, `the name was not selected:\n${output}`);
  assert.notEqual(run.status, 0, `the gate passed a file Prettier rejects:\n${output}`);
  assert.match(output, /leading-dash\.md/, `Prettier never named the file, so it was not checked:\n${output}`);
});

test("the same name passes once its content is formatted, so the gate is not merely red", () => {
  writeFileSync(join(repo, LEADING_DASH), "# Title\n\n- an item\n");
  git(["add", "-A"]);
  git(["commit", "-m", "format it"]);

  const run = runGate();
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, `a formatted file with a leading-dash name failed the gate:\n${output}`);
  // Prettier prints nothing per clean file, so the runner's own count is what shows the name was selected.
  assert.match(output, /changed: 1 file\(s\) versus origin\/main/, `the name was not selected:\n${output}`);
});
