import { requireValue } from "#shared/required-value.ts";
import { runSpecWorkerFromFile } from "./coverage-run.ts";

// Exit naturally without Deno.exit so Deno flushes V8 coverage on shutdown.
await runSpecWorkerFromFile(
  requireValue(Deno.args[0], "Spec coverage worker requires a job file path"),
);
