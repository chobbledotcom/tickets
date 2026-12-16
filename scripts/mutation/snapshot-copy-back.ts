/**
 * Bringing a snapshot run's file edits back to the live checkout.
 *
 * A run works inside a copy of the checkout, so anything it means to keep —
 * such as a pruned equivalent-mutant list — has to be carried back out before
 * the copy is deleted.
 */

import { join } from "@std/path";
import { compact, mapSequential } from "#fp";
import { withCopyBackLock } from "#scripts/mutation/isolation-lock.ts";
import { runSteps } from "#scripts/mutation/phases.ts";
import { writeWholeOrNotAtAll } from "#scripts/mutation/write-whole.ts";
import { errorMessage } from "#shared/error-message.ts";

/** One file to bring back, and what it held when the run started. */
export interface CopyBackFile {
  before: string;
  file: string;
}

/** Read what each file holds now, so a later change can be spotted. */
export const readCopyBackFiles = (
  root: string,
  files: string[],
): Promise<CopyBackFile[]> =>
  Promise.all(
    files.map(async (file) => ({
      before: await Deno.readTextFile(join(root, file)),
      file,
    })),
  );

/** Stop the copy when someone else edited the file during the run: the run's
 * version was built from the older text, so writing it would undo their edit. */
const assertUnchanged = async (
  root: string,
  { before, file }: CopyBackFile,
): Promise<void> => {
  if ((await Deno.readTextFile(join(root, file))) !== before) {
    throw new Error(
      `${file} changed while the isolated run was going, so its result was left behind. Re-run it on an unchanged checkout.`,
    );
  }
};

/** One file this run wrote back, with the text before and after the write. */
export interface WrittenFile {
  after: string;
  before: string;
  file: string;
}

/** Undo this run's own writes after a failure. A file that no longer holds
 * what this run wrote was edited again meanwhile — that edit stays. Every
 * file gets its restore attempt even when an earlier one fails, so one bad
 * path cannot leave the rest of the run's writes applied; what could not be
 * put back is reported rather than thrown, so the failure that triggered the
 * undo stays the one the caller rethrows. */
export const putBackOwnWrites = async (
  root: string,
  written: WrittenFile[],
): Promise<void> => {
  const problems = compact(
    await mapSequential(async ({ after, before, file }: WrittenFile) => {
      try {
        if ((await Deno.readTextFile(join(root, file))) === after) {
          await writeWholeOrNotAtAll(join(root, file), before);
          console.log(`Put back ${file}`);
        }
        return null;
      } catch (error) {
        return `${file}: ${errorMessage(error)}`;
      }
    })(written),
  );
  if (problems.length > 0) {
    console.error(`Could not put back every file:\n${problems.join("\n")}`);
  }
};

interface CheckedWriteOptions {
  onWrite?(file: string): void;
  verify?(): Promise<void>;
}

type WriteBatchOutcome =
  | { error: unknown; ok: false; written: WrittenFile[] }
  | { ok: true; written: WrittenFile[] };

const writeFailed = (
  error: unknown,
  written: WrittenFile[],
): WriteBatchOutcome => ({ error, ok: false, written });

/** Check the inputs before writes and roll back this batch on failure. */
export const writeCheckedFiles = async <Entry extends CopyBackFile>(
  root: string,
  files: readonly Entry[],
  nextText: (entry: Entry) => string | Promise<string>,
  { onWrite, verify }: CheckedWriteOptions = {},
): Promise<void> => {
  for (const entry of files) {
    await assertUnchanged(root, entry);
  }
  await verify?.();
  const outcome = await runSteps<Entry, WrittenFile[], WriteBatchOutcome>(
    files,
    [],
    async (entry, written) => {
      try {
        const after = await nextText(entry);
        await assertUnchanged(root, entry);
        if (after === entry.before) return { done: false, next: written };
        await writeWholeOrNotAtAll(join(root, entry.file), after);
        const nextWritten = [...written, { ...entry, after }];
        try {
          onWrite?.(entry.file);
          return { done: false, next: nextWritten };
        } catch (error) {
          return { done: true, value: writeFailed(error, nextWritten) };
        }
      } catch (error) {
        return { done: true, value: writeFailed(error, written) };
      }
    },
    async (written) => {
      try {
        await verify?.();
        return { ok: true, written };
      } catch (error) {
        return writeFailed(error, written);
      }
    },
  );
  if (!outcome.ok) {
    await putBackOwnWrites(root, outcome.written);
    throw outcome.error;
  }
};

/** Bring every kept file back, and report a failure as an exit code. */
export const bringFilesBack = async (
  root: string,
  workRoot: string,
  files: CopyBackFile[],
): Promise<number> => {
  try {
    await writeCheckedFiles(
      root,
      files,
      ({ file }) => Deno.readTextFile(join(workRoot, file)),
      { onWrite: (file) => console.log(`Updated ${file}`) },
    );
    return 0;
  } catch (error) {
    console.error(errorMessage(error));
    return 1;
  }
};

/**
 * Bring the run's kept files back, one run at a time across the checkout. The
 * question is asked again inside the lock: waiting for it is a moment long
 * enough to be interrupted, and an interrupted run keeps nothing.
 */
export const keepSnapshotFiles = (
  wasInterrupted: () => boolean,
  root: string,
  workRoot: string,
  copyBack: CopyBackFile[],
): Promise<number> =>
  withCopyBackLock(root, () =>
    wasInterrupted()
      ? Promise.resolve(0)
      : bringFilesBack(root, workRoot, copyBack),
  );
