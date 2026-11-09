/**
 * module: [[memod-edit-hooks]]
 * boundary: io
 * decided: the edit hook only advises because code is often untagged in the middle of an edit, and a blocking hook teaches agents to write filler tags
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function filePath(): string | undefined {
  try {
    const input = JSON.parse(readFileSync(0, "utf8")) as { tool_input?: { file_path?: string } };
    return input.tool_input?.file_path;
  } catch {
    return undefined; // advisory hook: unreadable input means nothing to check
  }
}

const file = filePath();
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

if (file !== undefined && (file.endsWith(".ts") || file.endsWith(".zig")) && !file.includes("/node_modules/")) {
  const run = spawnSync("node", [join(root, "src/main.ts"), "lint", "--only", file], { cwd: root, encoding: "utf8" });
  if (run.status === 1) {
    const context = `memod lint found problems in ${file}. Fix them before you finish:\n${run.stdout}`;
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } }));
  } else if (run.status !== 0) {
    console.error(`memod edit hook failed (exit ${run.status}): ${run.stderr}`);
  }
}
