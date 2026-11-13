#!/usr/bin/env node
// Runs a formatter or linter over the files this branch changes, not the whole tree.
//
// Why not the whole tree: 239 files predate any formatting rule, and reformatting them inside a release
// branch would bury the change under an unreviewable diff. This ratchet means new and changed code must be
// clean, while the existing debt is recorded rather than silently grandfathered.
//
// Usage: node scripts/ci/changed.mjs '*.ts' '*.tsx' -- npx prettier --check
import { spawnSync } from "node:child_process";

const separator = process.argv.indexOf("--");
if (separator === -1) {
  console.error("changed: expected globs, then --, then the command to run");
  process.exit(2);
}
const globs = process.argv.slice(2, separator).map((g) => g.replace(/^['"]|['"]$/g, "").replace(/^\*/, ""));
const command = process.argv.slice(separator + 1);
if (command.length === 0) {
  console.error("changed: no command after --");
  process.exit(2);
}

const requested = process.env.FULFILL402_BASE;
// A push to a brand-new branch reports an all-zero "before"; ignore it and use the base branch.
const base =
  requested && !/^0+$/.test(requested)
    ? requested
    : process.env.GITHUB_BASE_REF
      ? `origin/${process.env.GITHUB_BASE_REF}`
      : "origin/main";

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) {
    console.error(`changed: git ${args.join(" ")} failed: ${result.stderr.trim()}`);
    process.exit(2);
  }
  return result.stdout.split("\n").filter(Boolean);
}

// Merge-base covers a branch that has merged main; the plain diff covers the common case.
let files;
try {
  files = git(["diff", "--name-only", "--diff-filter=ACMR", `${base}...HEAD`]);
} catch {
  files = [];
}
if (files.length === 0 && !spawnSync("git", ["rev-parse", "--verify", "-q", base]).stdout?.toString().trim()) {
  console.error(`changed: ${base} does not resolve; checking the last commit instead`);
  files = git(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]);
}
const mergeBase = spawnSync("git", ["merge-base", base, "HEAD"], { encoding: "utf8" });
if (mergeBase.status === 0) {
  const fromMergeBase = git(["diff", "--name-only", "--diff-filter=ACMR", mergeBase.stdout.trim()]);
  files = [...new Set([...files, ...fromMergeBase])];
}
// Uncommitted work counts too: a pre-commit run must not pass because the change is still in the tree.
files.push(...git(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"]));

const selected = [...new Set(files)].filter((file) => globs.some((suffix) => file.endsWith(suffix)));
if (selected.length === 0) {
  console.log(`changed: no ${globs.join(" ")} files differ from ${base}; nothing to check`);
  process.exit(0);
}
console.log(`changed: ${selected.length} file(s) versus ${base}`);

// Resolve a tool name to its JavaScript entry point and run it with this Node, never through a shell.
// A shell would let a file name containing & or a quote become a command, and would split names with
// spaces into separate arguments. Every file name stays a literal argument here.
const TOOL_ENTRIES = {
  prettier: "node_modules/prettier/bin/prettier.cjs",
  eslint: "node_modules/eslint/bin/eslint.js",
};
const [tool, ...toolArgs] = command;
const entry = TOOL_ENTRIES[tool];
if (!entry) {
  console.error(`changed: unknown tool '${tool}'; expected one of ${Object.keys(TOOL_ENTRIES).join(", ")}`);
  process.exit(2);
}
const result = spawnSync(process.execPath, [entry, ...toolArgs, ...selected], {
  stdio: "inherit",
  shell: false,
});
process.exit(result.status ?? 2);
