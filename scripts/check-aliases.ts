#!/usr/bin/env -S deno run --allow-read=src,test,scripts,cli,e2e-payments --allow-env --allow-sys --allow-ffi

/**
 * Check the source trees for symbol aliases — import aliases, export aliases,
 * plain type aliases, and top-level constant aliases (see "No aliases" in
 * AGENTS.md). Run as part of `deno task precommit`, or on its own with
 * `deno task check:aliases`.
 */

import { SOURCE_DIRS } from "#scripts/source-dirs.ts";
import { runAliasCheck } from "./check-aliases/run.ts";
import { consoleOutput } from "./check-report.ts";

Deno.exit(await runAliasCheck(SOURCE_DIRS, consoleOutput));
