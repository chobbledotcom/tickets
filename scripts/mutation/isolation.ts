/**
 * Side-effecting supervisor for isolated mutation runs.
 *
 * It copies the checkout, starts the normal mutation script inside that copy,
 * and manages list/kill/clean commands for `.mutation-runs/`.
 */

import { relative } from "@std/path";
import { lazyRef } from "#fp";
import {
  INHERIT_STDIO,
  stopProcess,
  stopProcessNow,
} from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import {
  offTerminationSignals,
  onTerminationSignals,
} from "#scripts/termination-signals.ts";
import { errorMessage } from "#shared/error-message.ts";
import { envWith } from "./child-process.ts";
import {
  liveRunIdSet,
  removeFinishedRuns,
  removeInactiveRuns,
  removeWorkSnapshot,
  reportRemoveFailure,
  runIsOwned,
} from "./isolation-cleanup.ts";
import { withRunClaim, withRunClaimGuard } from "./isolation-lock.ts";
import { readRunRecords, writeRunRecord } from "./isolation-records.ts";
import {
  copyMutationSnapshot,
  createRunId,
  formatRunList,
  ISOLATION_USAGE,
  MUTATION_RUN_ID_ENV,
  MUTATION_RUN_ROOT_ENV,
  MUTATION_SNAPSHOT_CHILD_ENV,
  MUTATION_SUPERVISOR_PID_ENV,
  MUTATION_WORK_ROOT_ENV,
  type MutationRunRecord,
  markChildEnded,
  markFinished,
  markInterrupted,
  markRunning,
  newRunRecord,
  parseIsolationCommand,
  rewriteMutationArgs,
  runClaimPath,
  type SnapshotArgsFn,
  selectedRuns,
} from "./isolation-state.ts";
import { appendRunJournalEntry } from "./run-journal.ts";
import {
  type CopyBackFile,
  keepSnapshotFiles,
  readCopyBackFiles,
} from "./snapshot-copy-back.ts";

/** Runs a mutation command from its argv and returns a process exit code. */
type MutationCommandRunner = (args: string[], root?: string) => Promise<number>;

/** What a run does inside its copy of the checkout. */
export interface SnapshotRun {
  args: string[];
  /** Paths, relative to the checkout, to bring back when the run finishes. */
  copyBack?: string[];
  /** The script the child runs, relative to the checkout. */
  entryScript: string;
}

const MUTATION_ENTRY_SCRIPT = "scripts/mutation.ts";

/** Signal a run through its supervisor, never through the child's pid: the
 * child may have exited moments ago, and the record may not have caught up,
 * so its id may already be somebody else's. The supervisor is alive for the
 * whole run and stops its own child through the handle it holds. */
const signalRun = async (
  record: MutationRunRecord,
  force: boolean,
): Promise<boolean> => {
  if (!(await runIsOwned(record)) || record.supervisorPid === undefined) {
    return false;
  }
  try {
    Deno.kill(record.supervisorPid, force ? "SIGKILL" : "SIGTERM");
    return true;
  } catch {
    return false;
  }
};

const childEnv = (
  id: string,
  runRootPath: string,
  snapshotRoot: string,
): Record<string, string> =>
  envWith({
    [MUTATION_SNAPSHOT_CHILD_ENV]: "1",
    [MUTATION_RUN_ID_ENV]: id,
    [MUTATION_RUN_ROOT_ENV]: runRootPath,
    // The child keeps the run's claim fresh, and needs to know whether this
    // supervisor is still alive to release it when the child ends.
    [MUTATION_SUPERVISOR_PID_ENV]: String(Deno.pid),
    [MUTATION_WORK_ROOT_ENV]: snapshotRoot,
  });

const childArgs =
  (entryScript: string): SnapshotArgsFn =>
  (root, snapshotRoot, args) => [
    "run",
    "-A",
    entryScript,
    ...rewriteMutationArgs(root, snapshotRoot, args),
  ];

const forceStopChild = (
  child: Deno.ChildProcess | null,
  record: MutationRunRecord,
): void => {
  if (child) stopProcessNow(child);
  // Exiting here skips the claim's release, so take the claim down first —
  // under the takers' guard, so a child touch mid-write cannot put it back
  // after the removal. The child was just killed, so the guard frees in
  // moments even if that touch held it. Without the claim the run reads as
  // over at once instead of after a whole stale window.
  void withRunClaimGuard(record, () => {
    Deno.removeSync(runClaimPath(record));
    return Promise.resolve();
  }).finally(() => Deno.exit(130));
};

const killChildQuietly = (child: Deno.ChildProcess | null): void => {
  if (!child) return;
  try {
    child.kill();
  } catch {
    // It may already have exited.
  }
};

const settleRecord = (
  record: MutationRunRecord,
  interrupted: boolean,
  code: number,
): MutationRunRecord =>
  interrupted ? markInterrupted(record) : markFinished(record, code);

/**
 * Record the child's result, then bring back what the run means to keep. The
 * supervisor's claim on the run stays fresh throughout, so a clear-up
 * elsewhere can neither take the copy before its kept files are read nor take
 * the folder while the last record write lands in it.
 */
const finishChild = async (
  record: MutationRunRecord,
  wasInterrupted: () => boolean,
  code: number,
  root: string,
  copyBack: CopyBackFile[],
): Promise<{ exitCode: number; record: MutationRunRecord }> => {
  const failedToKeep =
    wasInterrupted() || copyBack.length === 0
      ? 0
      : await keepSnapshotFiles(
          wasInterrupted,
          root,
          record.workRoot,
          copyBack,
        );
  const interrupted = wasInterrupted();
  // A run that could not keep its files failed, whatever the child said.
  const exitCode = interrupted ? 130 : failedToKeep || code;
  const settled = settleRecord(record, interrupted, exitCode);
  await writeRunRecord(settled);
  // The journal is auxiliary: a failure here is reported and the run's own
  // verdict stands.
  try {
    await appendRunJournalEntry(root, settled);
  } catch (error) {
    console.error(
      `The mutation run's numbers could not be recorded in scripts/mutation/runs.jsonl: ${errorMessage(error)}`,
    );
  }
  return { exitCode, record: settled };
};

interface SnapshotRunState {
  getChild(): Deno.ChildProcess | null;
  getRecord(): MutationRunRecord;
  isInterrupted(): boolean;
  setChild(child: Deno.ChildProcess): void;
  setRecord(record: MutationRunRecord): void;
}

const runSnapshotProcess = async (
  run: SnapshotRun,
  root: string,
  initialRecord: MutationRunRecord,
  copyBack: CopyBackFile[],
  state: SnapshotRunState,
): Promise<number> => {
  console.log(`Creating isolated mutation run ${initialRecord.id}`);
  console.log(`Snapshot: ${relative(root, initialRecord.workRoot)}`);
  await copyMutationSnapshot(root, initialRecord.workRoot);
  if (state.isInterrupted()) {
    const interruptedRecord = markInterrupted(initialRecord);
    state.setRecord(interruptedRecord);
    await writeRunRecord(interruptedRecord);
    return 130;
  }
  const spawned = new Deno.Command(Deno.execPath(), {
    args: childArgs(run.entryScript)(root, initialRecord.workRoot, run.args),
    cwd: initialRecord.workRoot,
    env: childEnv(initialRecord.id, initialRecord.root, initialRecord.workRoot),
    ...INHERIT_STDIO,
  }).spawn();
  state.setChild(spawned);
  const runningRecord = markRunning(initialRecord, {
    pid: spawned.pid,
    supervisorPid: Deno.pid,
  });
  state.setRecord(runningRecord);
  await writeRunRecord(runningRecord);
  console.log(`Mutation child pid ${spawned.pid}`);

  const status = await spawned.status;
  const endedRecord = markChildEnded(runningRecord);
  state.setRecord(endedRecord);
  await writeRunRecord(endedRecord);
  const finished = await finishChild(
    endedRecord,
    state.isInterrupted,
    status.code,
    root,
    copyBack,
  );
  state.setRecord(finished.record);
  return finished.exitCode;
};

const recoverSnapshotFailure = async (
  error: unknown,
  state: SnapshotRunState,
): Promise<number> => {
  const runningChild = state.getChild();
  if (runningChild !== null) await stopProcess(runningChild, 250);
  const exitCode = state.isInterrupted() ? 130 : 1;
  const settled = settleRecord(
    state.getRecord(),
    state.isInterrupted(),
    exitCode,
  );
  state.setRecord(settled);
  try {
    await writeRunRecord(settled);
  } catch {
    // A failed write should not mask the original error.
  }
  console.error(errorMessage(error));
  return exitCode;
};

export const runInSnapshot = async (
  run: SnapshotRun,
  root = projectRoot,
): Promise<number> => {
  const { args } = run;
  const copyBack = await readCopyBackFiles(root, run.copyBack ?? []);
  await removeInactiveRuns(root);
  const id = createRunId();
  const initialRecord = newRunRecord(id, args, root);
  // Claimed before the record's first write and held until the snapshot is
  // gone, so there is no moment when a clear-up can see this run unowned.
  return await withRunClaim(initialRecord, async () => {
    await writeRunRecord(initialRecord);

    const [getRecord, setRecord] = lazyRef(() => initialRecord);
    const [getChild, setChild] = lazyRef<Deno.ChildProcess | null>(() => null);
    const [isInterrupted, setInterrupted] = lazyRef(() => false);
    const stopChild = (): void => {
      if (isInterrupted()) {
        forceStopChild(getChild(), getRecord());
        return;
      }
      setInterrupted(true);
      killChildQuietly(getChild());
    };
    onTerminationSignals(stopChild);

    const state: SnapshotRunState = {
      getChild,
      getRecord,
      isInterrupted,
      setChild,
      setRecord,
    };
    const exitCode = await runSnapshotProcess(
      run,
      root,
      initialRecord,
      copyBack,
      state,
    ).catch((error) => recoverSnapshotFailure(error, state));
    offTerminationSignals(stopChild);
    await removeWorkSnapshot(getRecord());
    return exitCode;
  });
};

export const runMutationInSnapshot: MutationCommandRunner = (
  args,
  root = projectRoot,
) => runInSnapshot({ args, entryScript: MUTATION_ENTRY_SCRIPT }, root);

const listRuns = async (root = projectRoot): Promise<number> => {
  const records = await readRunRecords(root);
  const liveRunIds = await liveRunIdSet(records);
  for (const line of formatRunList(records, liveRunIds, root)) {
    console.log(line);
  }
  return 0;
};

/** Run `body` over the runs matching `target`, or report + return 1 if none. */
const withSelectedRuns = async (
  target: string,
  root: string,
  body: (records: MutationRunRecord[]) => Promise<number>,
): Promise<number> => {
  const records = selectedRuns(await readRunRecords(root), target);
  if (records.length === 0) {
    console.error(`No isolated mutation run matched ${target}.`);
    return 1;
  }
  return body(records);
};

const signalMatchedRuns = async (
  records: MutationRunRecord[],
  force: boolean,
  target: string,
): Promise<number> => {
  const signalled = await Promise.all(
    records.map(async (record) =>
      (await signalRun(record, force)) ? record : null,
    ),
  );
  const killed = signalled.filter(
    (record): record is MutationRunRecord => record !== null,
  );
  for (const record of killed) console.log(`Signalled ${record.id}.`);
  if (killed.length === 0) {
    console.error(`No running isolated mutation run matched ${target}.`);
    return 1;
  }
  return 0;
};

const killRuns = (
  target: string,
  force: boolean,
  root = projectRoot,
): Promise<number> =>
  withSelectedRuns(target, root, (records) =>
    signalMatchedRuns(records, force, target),
  );

const removeMatchedRuns = async (
  records: MutationRunRecord[],
  target: string,
): Promise<number> => {
  const { failed, removed, skipped } = await removeFinishedRuns(records);

  for (const record of removed) console.log(`Removed ${record.id}.`);
  for (const result of failed) reportRemoveFailure("", result);
  for (const record of skipped) {
    console.error(`Skipped active isolated mutation run ${record.id}.`);
  }
  if (failed.length > 0) return 1;
  if (removed.length === 0) {
    console.error(`No cleanable isolated mutation run matched ${target}.`);
    return 1;
  }
  return 0;
};

const cleanRuns = (target: string, root = projectRoot): Promise<number> =>
  withSelectedRuns(target, root, (records) =>
    removeMatchedRuns(records, target),
  );

export const runIsolatedMutationCommand: MutationCommandRunner = async (
  args,
  root = projectRoot,
) => {
  const command = parseIsolationCommand(args);
  if (command.kind === "invalid") {
    console.error(command.message);
    console.error(ISOLATION_USAGE);
    return 1;
  }
  if (command.kind === "help") {
    console.log(ISOLATION_USAGE);
    return 0;
  }
  if (command.kind === "list") return await listRuns(root);
  if (command.kind === "kill") {
    return await killRuns(command.target, command.force, root);
  }
  if (command.kind === "clean") return await cleanRuns(command.target, root);
  return await runMutationInSnapshot(command.args, root);
};
