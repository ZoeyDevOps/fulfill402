// File-name selection for the changed-file ratchet.
//
// Extracted so it can be tested without a formatter or linter present: the failure this guards against was
// invisible in production (a non-ASCII name was quoted by git, failed the extension filter, and the gate
// reported "nothing to check" — a false green). See changed-names.test.mjs.

import { spawnSync } from "node:child_process";

// NUL-separated, so a name containing non-ASCII characters, a quote or a space comes back verbatim. Plain
// --name-only would quote those and they would then fail a suffix filter.
export function gitNames(args, cwd) {
  const result = spawnSync("git", [...args, "-z"], { encoding: "utf8", cwd });
  if (result.status !== 0) return null;
  return result.stdout.split("\0").filter(Boolean);
}

export function selectChangedFiles({ cwd, base, patterns }) {
  const baseResolves = spawnSync("git", ["rev-parse", "--verify", "-q", base], { encoding: "utf8", cwd }).status === 0;

  let files = gitNames(["diff", "--name-only", "--diff-filter=ACMR", `${base}...HEAD`], cwd) ?? [];

  if (files.length === 0 && !baseResolves) {
    // No usable base: fall back to the last commit rather than reporting nothing to check.
    files = gitNames(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"], cwd) ?? [];
  }

  const mergeBase = spawnSync("git", ["merge-base", base, "HEAD"], { encoding: "utf8", cwd });
  if (mergeBase.status === 0) {
    files.push(...(gitNames(["diff", "--name-only", "--diff-filter=ACMR", mergeBase.stdout.trim()], cwd) ?? []));
  }

  // Uncommitted work counts too: a pre-commit run must not pass because the change is still in the tree.
  files.push(...(gitNames(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"], cwd) ?? []));

  // A brand-new file is invisible to git diff until it is staged, so an untracked one would never be checked.
  files.push(...(gitNames(["ls-files", "--others", "--exclude-standard"], cwd) ?? []));

  const unique = [...new Set(files)];
  return {
    baseResolves,
    files: unique,
    selected: unique.filter((file) => patterns.some((pattern) => matches(file, pattern))),
  };
}

// "*.ts" and friends, matched on the basename's suffix — the same rule the script always used.
function matches(file, pattern) {
  // The CLI strips the leading "*", so the same intent arrives as ".ts"; both forms must select.
  if (pattern.startsWith(".")) return file.endsWith(pattern);
  if (pattern.startsWith("*.")) return file.endsWith(pattern.slice(1));
  return file === pattern || file.endsWith(`/${pattern}`);
}
