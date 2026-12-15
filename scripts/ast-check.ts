#!/usr/bin/env -S deno run --allow-read=src,test,scripts,cli,e2e-payments --allow-env --allow-sys --allow-ffi

/**
 * Single CLI entry point behind every declarative per-file code check.
 *
 * Run one rule via `deno task check:<name>` (for example,
 * `deno task check:nul-composite-keys`), or run every registered rule in a
 * single file-read and AST-parse pass via `deno task check:ast`.
 */

import { runAstCheckCli } from "./ast-check/run.ts";
import { consoleOutput } from "./check-report.ts";

Deno.exit(await runAstCheckCli(Deno.args[0], consoleOutput));
