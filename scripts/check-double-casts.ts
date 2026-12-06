#!/usr/bin/env -S deno run --allow-read=src,test,scripts,cli,e2e-payments --allow-env --allow-sys --allow-ffi

/**
 * Check the source trees for `as unknown as` casts (see "Offensive Programming"
 * in AGENTS.md). Run as part of `deno task precommit`, or on its own with
 * `deno task check:double-casts`.
 */

import { SOURCE_DIRS } from "#scripts/source-dirs.ts";
import { runDoubleCastsCheck } from "./check-double-casts/run.ts";
import { consoleOutput } from "./check-report.ts";

Deno.exit(await runDoubleCastsCheck(SOURCE_DIRS, consoleOutput));
