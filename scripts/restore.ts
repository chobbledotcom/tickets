#!/usr/bin/env -S deno run --allow-env --allow-read --allow-write --allow-net --allow-sys --allow-ffi

import { load } from "@std/dotenv";
import { setDenoEnv } from "#scripts/environment-values.ts";
import { runDenoScript } from "#scripts/script-runner.ts";
import { runRestoreTask } from "#src/restore.ts";

await runRestoreTask(await load(), setDenoEnv, runDenoScript);
