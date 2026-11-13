// Regression coverage for the changed-file selection. The bug this locks down: git quotes a non-ASCII path
// in its default name-only output, the quoted name failed the extension filter, and both the formatter and
// the linter reported "nothing to check" over a file Prettier rejected — a false-green gate.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { selectChangedFiles } from "./changed-names.mjs";

let repo;
let base;

function git(args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "f402-changed-"));
  git(["init", "-b", "main"]);
  git(["config", "user.email", "owner@example.invalid"]);
  git(["config", "user.name", "Owner"]);
  git(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
  git(["add", "-A"]);
  git(["commit", "-m", "base"]);
  base = git(["rev-parse", "HEAD"]);
  // The script compares against origin/main; give the fixture one.
  git(["update-ref", "refs/remotes/origin/main", base]);
});

after(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

test("a non-ASCII file name is selected, not silently dropped", () => {
  writeFileSync(join(repo, "résumé.ts"), "export const resume = 1;\n");
  git(["add", "-A"]);
  git(["commit", "-m", "unicode"]);

  const { selected } = selectChangedFiles({ cwd: repo, base: "origin/main", patterns: ["*.ts"] });
  assert.ok(
    selected.some((file) => file.endsWith("résumé.ts")),
    `expected résumé.ts among ${JSON.stringify(selected)}`,
  );
});

test("a name with a non-Latin-1 character is selected", () => {
  // A double quote cannot exist in a Windows file name, so the other shape git quotes by default is covered
  // here: a four-byte UTF-8 character. Both land in the same quoting path that hid the file before.
  writeFileSync(join(repo, "emoji-\u{1F680}.ts"), "export const emoji = 1;\n");
  git(["add", "-A"]);
  git(["commit", "-m", "emoji"]);

  const { selected } = selectChangedFiles({ cwd: repo, base: "origin/main", patterns: ["*.ts"] });
  assert.ok(
    selected.some((file) => file.endsWith("emoji-\u{1F680}.ts")),
    `expected the emoji-named file among ${JSON.stringify(selected)}`,
  );
});

test("a name with a space stays a single argument", () => {
  writeFileSync(join(repo, "two words.ts"), "export const spaced = 1;\n");
  git(["add", "-A"]);
  git(["commit", "-m", "spaced"]);

  const { selected } = selectChangedFiles({ cwd: repo, base: "origin/main", patterns: ["*.ts"] });
  assert.equal(
    selected.filter((file) => file.endsWith("two words.ts")).length,
    1,
    "a path with a space must be one entry, not two",
  );
});

test("an unmodified file is not selected", () => {
  const { selected } = selectChangedFiles({ cwd: repo, base: "origin/main", patterns: ["*.ts"] });
  assert.ok(!selected.includes("base.ts"), `base.ts was untouched but appeared in ${JSON.stringify(selected)}`);
});

test("an untracked new file is selected", () => {
  // New files never appear in a diff against HEAD, so before this rule a fresh file escaped both the
  // formatter and the linter until it was committed.
  writeFileSync(join(repo, "brand-new.ts"), "export const fresh = 1;");

  const { selected } = selectChangedFiles({ cwd: repo, base: "origin/main", patterns: ["*.ts"] });
  assert.ok(
    selected.some((file) => file.endsWith("brand-new.ts")),
    `expected the untracked file among ${JSON.stringify(selected)}`,
  );
});
