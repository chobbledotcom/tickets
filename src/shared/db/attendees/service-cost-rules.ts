// effects: pure
import {
  BUSINESS_COST,
  businessCostAccount,
  costAccount,
  WORLD,
} from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import type { RefPart } from "#accounting/refs.ts";
import { signedLegParts } from "#accounting/signed-leg.ts";
import { serviceCostDecision } from "#db/attendees/service-cost-machine-spec.ts";
import { sumOf } from "#fp";
import type { AccountRef, TransferInput } from "#shared/ledger/types.ts";
import { namedError } from "#shared/named-error.ts";
import { itemAt } from "#shared/required-value.ts";

export type RecordServiceCostInput = {
  readonly servicingId: number;
  readonly listingId: number | null;
  readonly amount: number;
  readonly occurredAt: string;
  readonly memo: string;
  readonly reference?: string | undefined;
};

export type ServiceCostReceipt = {
  readonly amount: number;
  readonly id: number;
  readonly kind: "recorded" | "replayed";
  readonly occurredAt: string;
};

export type CostEditResult =
  | { readonly kind: "not_found" }
  | { readonly kind: "reversed" }
  | { readonly amount: number; readonly kind: "stale" }
  | { readonly kind: "saved" };

export type ServiceCostPlan = {
  readonly leg: Pick<TransferInput, "amount" | "destination" | "source">;
  readonly memo: string;
  readonly occurredAt: string;
  readonly parts: RefPart[];
};

export const COST_REPLAY_MISMATCH =
  "A different service cost was already recorded for this request. " +
  "Reload the page and re-enter the cost.";
export const LISTING_NOT_HELD = "service cost must target a held listing";

export class ServiceCostInputError extends namedError(
  "ServiceCostInputError",
) {}
export class BlankCostReferenceError extends ServiceCostInputError {}
export class CostReplayMismatchError extends namedError(
  "CostReplayMismatchError",
) {}
export class ListingNotHeldError extends namedError("ListingNotHeldError") {}

export const isServiceCostRefusal = (error: unknown): error is Error =>
  error instanceof ListingNotHeldError ||
  error instanceof CostReplayMismatchError ||
  error instanceof ServiceCostInputError;

export const assertPositiveCostAmount = (amount: number): void => {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ServiceCostInputError(
      "service cost amount must be a positive integer",
    );
  }
};

export const serviceCostAccount = ({
  listingId,
  servicingId,
}: Pick<RecordServiceCostInput, "listingId" | "servicingId">): AccountRef =>
  listingId === null
    ? businessCostAccount(servicingId)
    : costAccount(listingId);

/** A NUL separates the internal adjustment memo from every operator note. */
export const ADJ_MEMO_PREFIX = "\x00svc_adj:";

/** The event group identifies a legacy cost even if its raw key looks like a digest. */
export const legacyCostParts = (
  input: Omit<RecordServiceCostInput, "memo">,
): RefPart[] => [
  KIND.serviceCost,
  input.servicingId,
  input.reference ?? "",
  input.listingId ?? BUSINESS_COST,
  input.occurredAt,
  input.amount,
];

export const planServiceCost = (
  input: RecordServiceCostInput,
): ServiceCostPlan => {
  assertPositiveCostAmount(input.amount);
  if (input.memo.includes("\x00")) {
    throw new ServiceCostInputError(
      "service cost note cannot contain NUL characters",
    );
  }
  if (input.reference?.trim() === "") {
    throw new BlankCostReferenceError("The service cost request key is blank.");
  }
  return {
    leg: signedLegParts(WORLD, serviceCostAccount(input))(input.amount),
    memo: input.memo,
    occurredAt: input.occurredAt,
    parts:
      input.reference === undefined
        ? [...legacyCostParts(input), input.memo]
        : ["service_cost_request", input.reference],
  };
};

/** The newest leg distinguishes two visits to the same amount. */
export const serviceCostBalance = (
  group: readonly { readonly amount: number; readonly id: number }[],
) => {
  const latest = itemAt(group, 0, "Missing original service cost");
  return {
    amount: sumOf((change: typeof latest) => change.amount)(group),
    revision: latest.id,
  };
};

/** A retry of the same amount succeeds even after the original revision expires. */
export const planServiceCostAdjustment = (
  current: {
    readonly account: AccountRef;
    readonly costId: number;
    readonly amount: number;
    readonly occurredAt: string;
    readonly revision: number;
  },
  targetAmount: number,
  revision: number | null,
):
  | Exclude<CostEditResult, { kind: "not_found" }>
  | (ServiceCostPlan & { kind: "post" }) => {
  const kind = serviceCostDecision(
    current.amount,
    targetAmount,
    revision === current.revision,
  );
  switch (kind) {
    case "saved":
    case "reversed":
      return { kind };
    case "stale":
      return { amount: current.amount, kind };
    case "post":
      return {
        kind,
        leg: signedLegParts(
          WORLD,
          current.account,
        )(targetAmount - current.amount),
        memo: `${ADJ_MEMO_PREFIX}${current.costId}`,
        occurredAt: current.occurredAt,
        parts: [
          "service_cost_revision",
          current.costId,
          current.revision,
          targetAmount,
        ],
      };
  }
};

/** A deleted service event leaves its original transfer but no cost row. */
export type StoredCostReplay = {
  readonly amount: number;
  readonly listingId: number | null;
  readonly memo: string | null;
  readonly occurredAt: string | null;
  readonly servicingId: number | null;
  readonly transferId: number;
};

export const matchesStoredCostReplay = (
  stored: StoredCostReplay,
  input: Pick<
    RecordServiceCostInput,
    "amount" | "listingId" | "memo" | "servicingId"
  >,
): stored is StoredCostReplay & { readonly occurredAt: string } =>
  stored.occurredAt !== null &&
  stored.servicingId === input.servicingId &&
  stored.amount === input.amount &&
  stored.listingId === input.listingId &&
  stored.memo === input.memo;

export const serviceCostReplayReceipt = (
  replay: StoredCostReplay & { readonly occurredAt: string },
  amountFor: (id: number) => { readonly amount: number },
): ServiceCostReceipt => ({
  amount: amountFor(replay.transferId).amount,
  id: replay.transferId,
  kind: "replayed",
  occurredAt: replay.occurredAt,
});
