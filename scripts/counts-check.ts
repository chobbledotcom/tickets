#!/usr/bin/env -S deno run --allow-read=. --allow-write=scripts --allow-env --allow-sys --allow-ffi --allow-run=git

/**
 * One entry behind every registry check. The `check:` deno task names the
 * check and carries its read and write permissions. The first argument names
 * the check, and the rest go to the record step: `--update` after a fix
 * records the fallen counts, and the update refuses a rise. Every check also
 * holds its registry to the merge base on `origin/main`. Run as part of
 * `deno task precommit`, or on its own through the `check:` task per check.
 */

import { consoleOutput } from "./check-report.ts";
import { runCommand } from "./precommit/git.ts";
import { projectRoot } from "./project-root.ts";
import {
  REGISTRIES,
  type RegistryName,
} from "./registry-ratchet/registries.ts";
import { type AnyRatchet, ratchetExit } from "./registry-ratchet/run.ts";
import { SOURCE_DIRS } from "./source-dirs.ts";

/** One loader per check. Each loads its own modules, so a task needs only
 * the permissions of the check it names. */
const RATCHETS: Record<RegistryName, () => Promise<AnyRatchet>> = {
  "comment-ste": async () =>
    (await import("./check-comments/ste-run.ts")).commentSteRatchet("src"),
  "double-casts": async () =>
    (await import("./check-double-casts/run.ts")).doubleCastsRatchet(
      SOURCE_DIRS,
    ),
  "file-lengths": async () =>
    (await import("./check-file-lengths/run.ts")).fileLengthRatchet(
      SOURCE_DIRS,
    ),
  ste: async () => (await import("./check-ste/run.ts")).steRatchetAt("."),
  "test-internals": async () =>
    (await import("./check-test-internals/run.ts")).testInternalsRatchet(
      ["test"],
      (await import("./check-test-internals/seam.ts")).REPOSITORY_SOURCE,
    ),
};

const [name, ...args] = Deno.args;

/** Whether `name` names a check this entry serves. */
const isRegistryName = (
  candidate: string | undefined,
): candidate is RegistryName =>
  candidate !== undefined && candidate in REGISTRIES;

if (!isRegistryName(name)) {
  console.error(
    `Unknown registry check: ${name ?? "(none)"}. Name one of: ${Object.keys(
      REGISTRIES,
    ).join(", ")}.`,
  );
  Deno.exit(2);
}

Deno.exit(
  await ratchetExit(name, await RATCHETS[name](), {
    args,
    output: consoleOutput,
    root: projectRoot,
    run: runCommand,
  }),
);
