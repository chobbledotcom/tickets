import { runCommand } from "#scripts/precommit/git.ts";
import { denoCommand } from "#scripts/process.ts";
import { typecheckCost } from "./typecheck-cost/run.ts";

const report = await typecheckCost(Deno.args, {
  check: (cwd) =>
    denoCommand(
      ["check", "-L", "debug", "--frozen", "src", "test", "cli", "scripts"],
      { cwd, stderr: "piped", stdin: "null", stdout: "null" },
    ).spawn(),
  run: runCommand,
});
console.log(report.markdown);
Deno.exit(report.code);
