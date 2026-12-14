import { consoleOutput } from "./check-report.ts";
import { checkComplexity } from "./check-type-complexity/run.ts";
import { runCommand } from "./precommit/git.ts";

Deno.exit(await checkComplexity(runCommand, consoleOutput, Deno.readTextFile));
