/**
 * The comment-language check's records and report: the per-file finding
 * counts the baseline keeps, and the compare that lets a count only fall
 * (see "Simplified Technical English — How We Write Documentation" in
 * AGENTS.md). The ratchet and the compare are the shared keyed registry check
 * in `scripts/registry-ratchet/keyed.ts`.
 */

import type { PerFileFinding } from "#scripts/check-runner.ts";
import {
  type KeyedCheck,
  keyedRatchet,
  type ScannedFile,
} from "#scripts/registry-ratchet/keyed.ts";
import type { Ratchet } from "#scripts/registry-ratchet/run.ts";
import {
  collectFromFiles,
  collectGateScriptFiles,
} from "#scripts/walk-files.ts";
import { isShippedMigration, SOURCE_DIR } from "./run.ts";
import { findCommentSteIssues } from "./ste.ts";

/** One count per rule in each file, placed at the finding's line. */
const SPEC: Pick<KeyedCheck<PerFileFinding>, "keyOf" | "name" | "whereOf"> = {
  keyOf: (finding) => finding.rule,
  name: "comment-ste",
  whereOf: (file, finding) => `${file}:${finding.line}`,
};

/** Every authored source file under `root`, with the findings its comments
 * carry. Shipped dated migrations stay out: their prose is append-only
 * history the repo declines to edit. */
export const readCommentFiles = (
  root: string,
): Promise<ScannedFile<PerFileFinding>[]> =>
  collectFromFiles([root], collectGateScriptFiles, (file, content) =>
    isShippedMigration(file)
      ? []
      : [{ file, findings: findCommentSteIssues(content) }],
  );

/**
 * The comment-language check over `root`, which defaults to the source tree
 * the comment checks read. A rule above its recorded count reports its
 * findings. A file that now counts fewer asks for the baseline to record the
 * step. Files whose comments are clean hold no entry.
 */
export const commentSteRatchet = async (
  root: string = SOURCE_DIR,
): Promise<Ratchet<"keyed">> => {
  const files = await readCommentFiles(root);
  return keyedRatchet({
    ...SPEC,
    extra: [],
    files,
    read: files.map(({ file }) => file),
    recorded: files.filter(({ findings }) => findings.length > 0),
  });
};
