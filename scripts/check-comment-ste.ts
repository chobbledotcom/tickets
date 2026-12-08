#!/usr/bin/env -S deno run --allow-read=src

/**
 * Check source comments against the mechanical Simplified Technical English
 * rules (see "Simplified Technical English" in AGENTS.md). Run as part of
 * `deno task precommit`, or on its own with `deno task check:comment-ste`.
 */

import { SOURCE_DIR } from "./check-comments/run.ts";
import { runCommentSteCheck } from "./check-comments/ste-run.ts";
import { consoleOutput } from "./check-report.ts";

Deno.exit(await runCommentSteCheck([SOURCE_DIR], consoleOutput));
