#!/usr/bin/env -S deno run --allow-read=.

/**
 * Check every Markdown document against the mechanical Simplified Technical
 * English rules (see "Simplified Technical English — How We Write
 * Documentation" in AGENTS.md). Nothing is accepted outside `records.json`.
 * Run as part of `deno task precommit`, or on its own with
 * `deno task check:ste`.
 */

import { consoleOutput } from "./check-report.ts";
import { runSteCheckAt } from "./check-ste/run.ts";

Deno.exit(await runSteCheckAt(".", consoleOutput));
