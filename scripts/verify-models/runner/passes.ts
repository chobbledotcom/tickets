import { fromFileUrl, join } from "@std/path";
import * as esbuild from "esbuild";
import { once } from "#fp";
import { withCleanup } from "#scripts/cleanup.ts";
import { lstatOrNull } from "#scripts/not-found.ts";
import { denoLoaderPlugins } from "#scripts/static-assets/deno-loader.ts";
import {
  checkArgs,
  type ModelCheck,
} from "#scripts/verify-models/runner/jobs.ts";
import type { PassStore } from "#scripts/verify-models/runner/run.ts";
import { controlEvidence } from "#scripts/verify-models/spec.ts";
import { directoryEntries } from "#scripts/walk-files.ts";
import { requireValue } from "#shared/required-value.ts";
import { sha256Hex } from "#shared/sha256.ts";

const PASS_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Hash the verdict and its dependencies, not comments or unused exports.
 * The bundle stays in memory. The runner never executes it. */
export const verdictDigest = (entry: string): Promise<string> =>
  withCleanup(async () => {
    const { outputFiles } = await esbuild.build({
      bundle: true,
      entryPoints: [entry],
      format: "esm",
      legalComments: "none",
      minifyWhitespace: true,
      platform: "neutral",
      plugins: denoLoaderPlugins(),
      write: false,
    });
    const [bundle] = outputFiles;
    return sha256Hex(requireValue(bundle, "Missing verdict bundle.").contents);
  }, [() => esbuild.stop()]);

/** The runner supplies the trace text outside the verdict bundle. */
const runnerRule = once(() =>
  verdictDigest(fromFileUrl(new URL("./check.ts", import.meta.url))),
);

/** One name for everything that decides a verdict: the acceptance rule, the
 *  checker, the command, the kind of evidence, and each TLA file in the work
 *  directory. */
export const checkKey = async (
  check: ModelCheck,
  checker: string,
  rule: string,
): Promise<string> => {
  // JSON omits undefined fields. Refuse them before a cache lookup.
  const evidence = check.kind === "control" ? controlEvidence(check) : null;
  const entries = await directoryEntries(check.directory);
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile && entry.name.endsWith(".tla"))
      .map((entry) => entry.name)
      .toSorted()
      .map(async (name) => [
        name,
        await Deno.readTextFile(join(check.directory, name)),
      ]),
  );
  return sha256Hex(
    JSON.stringify([
      rule,
      checker,
      check.kind,
      checkArgs(check),
      files,
      evidence?.witnesses,
    ]),
  );
};

const recorded = async (pass: string) =>
  (await lstatOrNull(pass))?.isFile === true;

/** Another run can record the same pass. Never write through a link. */
const recordPass = async (pass: string): Promise<void> => {
  try {
    await Deno.writeTextFile(pass, "", { createNew: true });
  } catch (error) {
    if (error instanceof Deno.errors.AlreadyExists && (await recorded(pass)))
      return;
    throw error;
  }
};

/** An empty file records each pass under the name of its inputs. The checker
 *  gives one verdict for one set of inputs, so a recorded check does not run
 *  again. */
export const passStore = async (
  directory: string,
  checker: string,
): Promise<PassStore> => {
  await Deno.mkdir(directory, { recursive: true });
  const rule = await runnerRule();
  return async (check) => {
    const pass = join(directory, await checkKey(check, checker, rule));
    if (!(await recorded(pass))) {
      return () => recordPass(pass);
    }
    const now = new Date();
    await Deno.utime(pass, now, now);
    return "known";
  };
};

/** Remove each pass that no run used for 30 days. */
export const forgetOldPasses = async (
  directory: string,
  now: number,
): Promise<void> => {
  for (const entry of await directoryEntries(directory)) {
    const file = join(directory, entry.name);
    const info = await lstatOrNull(file);
    if (!info?.isFile) continue;
    const used = requireValue(
      info.mtime,
      `The pass ${file} has no change time.`,
    );
    if (now - used.getTime() > PASS_LIFETIME_MS) await Deno.remove(file);
  }
};
