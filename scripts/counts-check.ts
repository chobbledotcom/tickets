/**
 * Run through one of the `check:` deno tasks. Each task grants only the
 * permissions of the check it names.
 *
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
    (await import("./check-comments/ste-run.ts")).commentSteRatchet(),
  "double-casts": async () => {
    const { doubleCastsRatchet } = await import("./check-double-casts/run.ts");
    return doubleCastsRatchet(SOURCE_DIRS);
  },
  "file-lengths": async () => {
    const { fileLengthRatchet } = await import("./check-file-lengths/run.ts");
    return fileLengthRatchet(SOURCE_DIRS);
  },
  "single-assignment": async () => {
    const { singleAssignmentRatchet } = await import(
      "./check-single-assignment/run.ts"
    );
    return singleAssignmentRatchet(SOURCE_DIRS, runCommand);
  },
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
