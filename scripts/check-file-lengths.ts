#!/usr/bin/env -S deno run --allow-read=src,test,scripts,cli,e2e-payments

/**
 * Check the source trees for a file over the 500-line limit (see "Keep code
 * and test files under ~400 lines" in AGENTS.md). Nothing is accepted: each
 * file over the limit must be split. Run as part of `deno task precommit`, or
 * on its own with `deno task check:file-lengths`.
 */

import { SOURCE_DIRS } from "#scripts/source-dirs.ts";
import { runFileLengthCheck } from "./check-file-lengths/run.ts";
import { consoleOutput } from "./check-report.ts";

Deno.exit(await runFileLengthCheck(SOURCE_DIRS, consoleOutput));
