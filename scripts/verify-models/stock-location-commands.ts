import { generateKeyPair } from "#crypto/hybrid.ts";
import {
  deleteStockLocation,
  getStockLocation,
  type StockLocation,
  stockLocationWrites,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { once } from "#fp";
import {
  corruptOneFact,
  type ModelDataSource,
  type TlaFact,
  tlaModule,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import {
  installPublicKey,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireSuccess } from "#shared/result.ts";
import type { StockLocationTransition } from "#shared/stock/commands.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  action: "Str",
  afterRevision: "Int",
  afterStatus: "Str",
  beforeRevision: "Int",
  beforeStatus: "Str",
  outcome: "Str",
  requestRevision: "Int",
} as const;
/* jscpd:ignore-end */

type Fact = TlaFact<typeof fields>;

type Command = { readonly event: "delete" } | StockLocationTransition;

/** Read both sides of the real write. Zero denotes a missing revision, not
 *  a stored value. An unexpected error does not become a refusal fact. */
const observe = async (id: number, command: Command): Promise<Fact> => {
  const before = await getStockLocation(id);
  const verdict =
    command.event === "delete"
      ? await deleteStockLocation(id)
      : await transitionStockLocation(id, command);
  const after = await getStockLocation(id);
  return {
    action: command.event,
    afterRevision: after?.revision ?? 0,
    afterStatus: after?.status ?? "absent",
    beforeRevision: before?.revision ?? 0,
    beforeStatus: before?.status ?? "absent",
    outcome: verdict.ok ? "written" : verdict.error,
    requestRevision: command.event === "delete" ? 0 : command.revision,
  };
};

/** Start each order from a location that the production commands mark Full. */
const fullLocation = async (code: string): Promise<StockLocation> => {
  const made = requireSuccess(
    await stockLocationWrites.create({
      code,
      expectedRevision: null,
      innerHeightMm: null,
      innerLengthMm: null,
      innerWidthMm: null,
      kind: "bin",
      maxVolumeCm3: null,
      maxWeightG: null,
      name: code,
      notes: "",
      parentPath: "",
    }),
    `The model cannot add ${code}`,
  );
  return requireSuccess(
    await transitionStockLocation(made.id, {
      event: "mark_full",
      revision: made.revision,
    }),
    `The model cannot mark ${code} as full`,
  );
};

const ownerKeyPair = once(generateKeyPair);

/** Observe a fresh reopen, a stale reopen, and two deletes. */
const proofFacts = (): Promise<Fact[]> =>
  withSubscriptionDb(async () => {
    const { publicKey } = await ownerKeyPair();
    await installPublicKey(publicKey);
    const full = await fullLocation("FIRST");
    const held = await observe(full.id, {
      event: "quarantine",
      revision: full.revision,
    });
    const reopen = { event: "reopen", revision: full.revision } as const;
    const stale = await observe(full.id, reopen);
    const retired = await observe(full.id, {
      event: "retire",
      revision: held.afterRevision,
    });
    const deletes = await Array.fromAsync([1, 2], () =>
      observe(full.id, { event: "delete" }),
    );
    const other = await fullLocation("SECOND");
    const fresh = await observe(other.id, {
      ...reopen,
      revision: other.revision,
    });
    return [held, stale, retired, ...deletes, fresh];
  });

const commandData =
  (control?: (facts: readonly Fact[]) => readonly Fact[]): ModelDataSource =>
  async () => {
    const facts = await proofFacts();
    return tlaModule("StockLocationCommandsData", [
      tlaRecords("CommandFacts", fields, control ? control(facts) : facts),
    ]);
  };

const corruptCommand = (
  outcome: string,
  change: (fact: Fact) => Fact,
): ModelDataSource =>
  commandData((facts) =>
    corruptOneFact(
      facts,
      (fact) => fact.outcome === outcome,
      `The model has no command with outcome ${outcome}`,
      change,
    ),
  );

export const stockLocationCommandData = commandData();

/** A stale command commits, as it would without the revision check. */
export const staleReopenData = corruptCommand("stale", (fact) => ({
  ...fact,
  afterRevision: fact.beforeRevision + 1,
  afterStatus: "active",
  outcome: "written",
}));

/** The second delete fails with a server error instead of not found. */
export const failedSecondDeleteData = corruptCommand("not-found", (fact) => ({
  ...fact,
  outcome: "failed",
}));
