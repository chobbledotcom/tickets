#!/usr/bin/env -S deno run --allow-read=src --allow-env --allow-sys --allow-ffi

/**
 * Single CLI entry point behind every declarative AST check over `src/`.
 *
 * Run via `deno task check:<name>` (for example,
 * `deno task check:nul-composite-keys`).
 */

import { runAstCheckCli } from "./ast-check/run.ts";
import { consoleOutput } from "./check-report.ts";

Deno.exit(await runAstCheckCli(Deno.args[0], ["src"], consoleOutput));
