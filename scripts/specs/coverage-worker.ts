import * as v from "valibot";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";
import { runSpecWorkerFromFile } from "./coverage-worker-job.ts";

const [jobPath] = v.parse(v.tuple([NonEmptyTextSchema]), Deno.args);

// Exit naturally without Deno.exit so Deno flushes V8 coverage on shutdown.
await runSpecWorkerFromFile(jobPath);
