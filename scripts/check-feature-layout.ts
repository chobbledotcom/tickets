#!/usr/bin/env -S deno run --allow-read=src

/**
 * Check that collocated feature folders under `src/features/` use standard
 * entry filenames. Run as part of `deno task precommit`, or on its own with
 * `deno task check:feature-layout`.
 */

import {
  runFeatureLayoutCheck,
  SOURCE_DIR,
} from "./check-feature-layout/run.ts";
import { consoleOutput } from "./check-report.ts";

Deno.exit(await runFeatureLayoutCheck(SOURCE_DIR, consoleOutput));
