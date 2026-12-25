import { execFileSync } from "node:child_process";

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8", timeout: 5000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
}

function onlyLabChanges(previous, current) {
  const sha = /^[0-9a-f]{40}$/;
  if (!sha.test(previous) || !sha.test(current) || previous === current) return false;
  // The command runs at the repository root, before dependencies are installed.
  if (git("rev-parse", "--show-prefix").trim() || git("rev-parse", "HEAD").trim() !== current) return false;
  git("merge-base", "--is-ancestor", previous, current);
  // Treat renames as delete + add so both paths must be allowed.
  const diff = git("diff", "--name-only", "-z", "--no-renames", "--ignore-submodules=none", previous, current, "--");
  return diff.endsWith("\0") && diff.slice(0, -1).split("\0").every(path =>
    path.startsWith("lab/") || path.startsWith("docs/lab/"));
}

// Vercel continues the build on exit 1. Never skip on an inconclusive comparison.
process.exitCode = 1;
try {
  if (onlyLabChanges(process.env.VERCEL_GIT_PREVIOUS_SHA, process.env.VERCEL_GIT_COMMIT_SHA)) {
    console.log("Skipping build. Only Lab files changed since the last successful deployment.");
    process.exitCode = 0;
  } else {
    console.log("Building game. No confirmed Lab-only change.");
  }
} catch {
  console.log("Building game. Git history could not be verified.");
}
