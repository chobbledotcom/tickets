import { compact, mapSequential, partition } from "#fp";
import { withCleanup } from "#scripts/cleanup.ts";
import {
  type RegistryScope,
  type ResolvedEntry,
  readEquivalentRegistry,
  registryEntryId,
  registryRewrites,
  summarizeEntries,
} from "./equivalent-registry.ts";
import { type ProofReview, proofReviews } from "./equivalent-review.ts";
import { createStaticGates, type StaticGate } from "./execution.ts";
import { applyMutant } from "./generate.ts";
import { writeCheckedFiles } from "./snapshot-copy-back.ts";

/** What the audit's distinguishing-input phase needs to run one sweep. */
export interface ReproveContext {
  root: string;
  signal: AbortSignal;
}

/** The entries a test run killed: their registry chunks, for pruning, and
 * their lines, for the report. */
export interface ReproveOutcome {
  killedChunks: Set<string>;
  killedLines: string[];
  /** Entries whose source has no direct test to distinguish with: left
   * standing, and owed a note in the report. */
  untested: string[];
}

interface GateContext {
  gates: StaticGate[];
  signal: AbortSignal;
  workspace: string;
}

const failedGate = async (
  file: string,
  context: GateContext,
): Promise<StaticGate | null> => {
  for (const gate of context.gates) {
    const code = await gate.exit(file, context.workspace, context.signal);
    context.signal.throwIfAborted();
    if (code !== 0) return gate;
  }
  return null;
};

export interface EquivalentAuditOptions extends RegistryScope {
  signal?: AbortSignal;
  write: boolean;
}

export interface EquivalentAuditResult {
  checked: number;
  killedByLint: string[];
  killedByTests: string[];
  killedByTypeCheck: string[];
  /** Records whose exact keys no longer resolve. */
  missing: string[];
  /** Confirmed entries that survive the attempted checks. */
  retained: number;
  /** Surviving entries that need a new proof. */
  unconfirmed: ProofReview[];
  /** Entries whose sources have no mapped direct tests. */
  untested: string[];
}

export interface EquivalentAuditDeps {
  createGates(): StaticGate[];
  /** Run each gate survivor against its mapped direct tests. */
  reprove?(
    entries: ResolvedEntry[],
    context: ReproveContext,
  ): Promise<ReproveOutcome>;
}

const realDeps: EquivalentAuditDeps = { createGates: createStaticGates };

const failedGateFor = async (
  entry: ResolvedEntry,
  context: GateContext,
): Promise<"lint" | "type-check" | null> => {
  await Deno.writeTextFile(
    entry.file,
    applyMutant(entry.original, entry.mutant),
  );
  return await withCleanup(
    async () => (await failedGate(entry.file, context))?.phase ?? null,
    [() => Deno.writeTextFile(entry.file, entry.original)],
  );
};

interface AuditClassification {
  killedByLint: string[];
  killedByTypeCheck: string[];
  killedChunks: Set<string>;
}

const auditEntries = async (
  entries: ResolvedEntry[],
  context: GateContext,
): Promise<AuditClassification> => {
  const files = new Set(entries.map((entry) => entry.file));
  for (const file of files) {
    const failed = await failedGate(file, context);
    if (failed) {
      throw new Error(`Unmutated ${file} does not pass ${failed.label}.`);
    }
  }

  const outcomes = await mapSequential(async (entry: ResolvedEntry) => {
    context.signal.throwIfAborted();
    return { entry, failed: await failedGateFor(entry, context) };
  })(entries);
  const killed = outcomes.filter(
    (
      outcome,
    ): outcome is { entry: ResolvedEntry; failed: "lint" | "type-check" } =>
      outcome.failed !== null,
  );
  const [lintKilled, typeCheckKilled] = partition(
    (outcome: { entry: ResolvedEntry; failed: "lint" | "type-check" }) =>
      outcome.failed === "lint",
  )(killed);
  const { chunks: killedChunks } = summarizeEntries(
    killed.map(({ entry }) => entry),
  );
  return {
    killedByLint: lintKilled.map(({ entry }) => entry.line),
    killedByTypeCheck: typeCheckKilled.map(({ entry }) => entry.line),
    killedChunks,
  };
};

const reviewSurvivors = async (
  survivors: ResolvedEntry[],
  killedChunks: ReadonlySet<string>,
): Promise<ProofReview[]> => {
  const reviewEntry = proofReviews();
  const remaining = survivors.filter(
    (entry) => !killedChunks.has(registryEntryId(entry)),
  );
  return compact(await mapSequential(reviewEntry)(remaining));
};

/** Run checks against exact matches, then classify the remaining records. */
export const auditEquivalentMutants = async (
  options: EquivalentAuditOptions,
  deps: EquivalentAuditDeps = realDeps,
): Promise<EquivalentAuditResult> => {
  const { root } = options;
  const { missing, registries, resolved } =
    await readEquivalentRegistry(options);
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const gates = resolved.length === 0 ? [] : deps.createGates();
  const staticResult = await auditEntries(resolved, {
    gates,
    signal,
    workspace: root,
  });

  const survivors = resolved.filter(
    (entry) => !staticResult.killedChunks.has(registryEntryId(entry)),
  );
  const reproved =
    deps.reprove && survivors.length > 0
      ? await deps.reprove(survivors, { root, signal })
      : { killedChunks: new Set<string>(), killedLines: [], untested: [] };
  const killedChunks = new Set([
    ...staticResult.killedChunks,
    ...reproved.killedChunks,
  ]);

  const unconfirmed = await reviewSurvivors(survivors, killedChunks);

  const { chunks: missingChunks, lines: missingLines } =
    summarizeEntries(missing);
  signal.throwIfAborted();
  if (options.write && (killedChunks.size > 0 || missing.length > 0)) {
    const removals = new Map<string, string>(
      [...killedChunks, ...missingChunks].map((id) => [id, ""]),
    );
    const changes = registryRewrites(registries, removals);
    await writeCheckedFiles(root, changes, (entry) => entry.after);
  }
  return {
    checked: resolved.length + missing.length,
    killedByLint: staticResult.killedByLint,
    killedByTests: reproved.killedLines,
    killedByTypeCheck: staticResult.killedByTypeCheck,
    missing: missingLines,
    retained: resolved.length - killedChunks.size - unconfirmed.length,
    unconfirmed,
    untested: reproved.untested,
  };
};
