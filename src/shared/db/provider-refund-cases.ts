import { queryOnePrimary } from "#db/client.ts";
import { projectPageRows } from "#db/fill-together.ts";
import {
  loadPaymentReference,
  paymentReferenceIndex,
} from "#db/payment-reference-store.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { type Money, money } from "#payment/money.ts";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import {
  type RefundOwnerChoices,
  refundOwnerChoices,
} from "#payment/refund-authority-choice.ts";
import { refundAuthorityWorkSql } from "#payment/refund-authority-lifecycle.ts";
import {
  type RefundAuthorityState,
  type RefundAuthorityStateName,
  type RefundOwnerChoiceReason,
  readRefundAuthorityState,
  refundLocalMirror,
  refundStateMirror,
} from "#payment/refund-authority-state.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import { writeProviderRefundCursor } from "#shared/provider-refund-cursor.ts";
import { requireValue } from "#shared/required-value.ts";
import { isPositiveSafeInteger } from "#shared/validation/number.ts";
import { isPaymentProvider, type PaymentProviderType } from "#types";

const PAGE_SIZE = 20;
const CASE_SQL = refundAuthorityWorkSql("charge.");

export interface ProviderRefundCaseSummary {
  readonly captured: Money;
  readonly id: number;
  readonly provider: PaymentProviderType;
  readonly refunded: Money;
  readonly revision: number;
  readonly state: RefundAuthorityStateName;
}

interface ProviderRefundCaseDetail extends ProviderRefundCaseSummary {
  readonly reference: TaggedPaymentReference;
}

interface OwnerChoiceProviderRefundCase extends ProviderRefundCaseDetail {
  readonly choices: RefundOwnerChoices;
  readonly reason: RefundOwnerChoiceReason;
  readonly state: "needs_owner_choice";
}

interface ProviderCheckRefundCase extends ProviderRefundCaseDetail {
  readonly choices: null;
  readonly reason: "provider_conflict";
  readonly state: "needs_provider_check";
}

interface AutomaticProviderRefundCase extends ProviderRefundCaseDetail {
  readonly choices: null;
  readonly reason: null;
  readonly state: Exclude<
    RefundAuthorityStateName,
    "needs_owner_choice" | "needs_provider_check"
  >;
}

export type ProviderRefundCase =
  | AutomaticProviderRefundCase
  | OwnerChoiceProviderRefundCase
  | ProviderCheckRefundCase;

type RefundAttentionState = Extract<
  RefundAuthorityState,
  { kind: "needs_owner_choice" | "needs_provider_check" }
>;

const refundAttentionDetail = <State extends RefundAttentionState>(
  detail: ProviderRefundCaseDetail,
  state: State,
): ProviderRefundCaseDetail & Pick<State, "reason"> => ({
  ...detail,
  reason: state.reason,
});

export interface ProviderRefundCasePage {
  readonly cases: readonly ProviderRefundCaseSummary[];
  readonly nextCursor: string | null;
}

type Whole = number | bigint;

interface SummaryRow {
  readonly captured_amount: Whole;
  readonly currency: string;
  readonly id: Whole;
  readonly provider: string;
  readonly refunded_amount: Whole;
  readonly revision: Whole;
  readonly state: RefundAuthorityStateName;
}

export interface StoredProviderRefundCase extends SummaryRow {
  readonly capability: string;
  readonly provider_reference: string;
  readonly reference_index: string;
  readonly refund_local_state: string;
  readonly refund_state: string;
}

export const refundCaseWholeNumber = (value: Whole, name: string): number => {
  const number = Number(value);
  if (!isPositiveSafeInteger(number)) {
    throw new Error(`payment_charges.${name} is not a safe whole number`);
  }
  return number;
};

const providerFrom = (value: string): PaymentProviderType => {
  if (!isPaymentProvider(value)) {
    throw new Error("payment_charges.provider is invalid");
  }
  return value;
};

export const providerRefundCaseSummary = (
  row: SummaryRow,
): ProviderRefundCaseSummary => {
  const captured = money(row.captured_amount, row.currency);
  if (captured === null) {
    throw new Error("payment_charges captured money is invalid");
  }
  const refunded = money(row.refunded_amount, row.currency);
  if (refunded === null) {
    throw new Error("payment_charges refunded money is invalid");
  }
  return {
    captured,
    id: refundCaseWholeNumber(row.id, "id"),
    provider: providerFrom(row.provider),
    refunded,
    revision: refundCaseWholeNumber(row.revision, "refund_revision"),
    state: row.state,
  };
};

export const readProviderRefundCaseState = (
  row: StoredProviderRefundCase,
): RefundAuthorityState => {
  const state = readRefundAuthorityState(
    row.refund_state,
    "payment_charges.refund_state",
  );
  if (
    refundStateMirror(state) !== row.state ||
    refundLocalMirror(state) !== row.refund_local_state ||
    state.request.capability !== row.capability
  ) {
    throw new Error("Payment charge refund-state mirrors do not match");
  }
  const provider = providerFrom(row.provider);
  if (
    state.request.capability !== PAYMENT_PROVIDERS[provider].refundCapability
  ) {
    throw new Error("Payment charge refund capability does not match provider");
  }
  return state;
};

export const loadProviderRefundCaseReference = async (
  row: StoredProviderRefundCase,
  privateKey: CryptoKey,
): Promise<TaggedPaymentReference> => {
  const reference = await loadPaymentReference(
    row.provider_reference,
    privateKey,
    "payment_charges.provider_reference",
  );
  if (reference.kind !== "tagged") {
    throw new Error("Payment charge reference is not provider-qualified");
  }
  if (
    reference.provider !== providerFrom(row.provider) ||
    (await paymentReferenceIndex(reference)) !== row.reference_index
  ) {
    throw new Error("Payment charge reference does not match its blind index");
  }
  return reference;
};

export const providerRefundCasesPart = (after?: number) => {
  if (after !== undefined && !isPositiveSafeInteger(after)) {
    throw new Error("Refund-case boundary must be a positive safe integer");
  }
  const statement = typedSql<RowsStatement<SummaryRow>>(
    sql`SELECT charge.id,
            charge.provider,
            charge.captured_amount,
            charge.currency,
            charge.refunded_amount,
            charge.refund_revision AS revision,
            charge.refund_state_name AS state
       FROM payment_charges AS charge
      WHERE ${CASE_SQL}
        ${after === undefined ? sql`` : sql`AND charge.id > ${after}`}
      ORDER BY charge.id
      LIMIT ${PAGE_SIZE + 1}`,
  );
  return projectPageRows(statement, refundCasePage);
};

const refundCasePage = async (
  rows: SummaryRow[],
): Promise<ProviderRefundCasePage> => {
  const page = rows.slice(0, PAGE_SIZE).map(providerRefundCaseSummary);
  return {
    cases: page,
    nextCursor:
      rows.length > PAGE_SIZE
        ? await writeProviderRefundCursor(
            requireValue(page.at(-1), "Refund case page entry missing").id,
          )
        : null,
  };
};

const detailRow = (id: number): Promise<StoredProviderRefundCase | null> =>
  queryOnePrimary<StoredProviderRefundCase>(
    sql`SELECT charge.id,
            charge.provider,
            charge.provider_reference,
            charge.reference_index,
            charge.capability,
            charge.captured_amount,
            charge.currency,
            charge.refunded_amount,
            charge.refund_state,
            charge.refund_state_name AS state,
            charge.refund_local_state,
            charge.refund_revision AS revision
       FROM payment_charges AS charge
      WHERE charge.id = ${id}
         AND ${CASE_SQL}
      LIMIT 1`,
  );

export const loadProviderRefundCase = async (
  id: number,
  privateKey: CryptoKey,
): Promise<ProviderRefundCase | null> => {
  if (!isPositiveSafeInteger(id)) return null;
  const row = await detailRow(id);
  if (row === null) return null;
  const summary = providerRefundCaseSummary(row);
  const state = readProviderRefundCaseState(row);
  const reference = await loadProviderRefundCaseReference(row, privateKey);
  const detail = { ...summary, reference };
  if (state.kind === "needs_owner_choice") {
    return {
      ...refundAttentionDetail(detail, state),
      choices: refundOwnerChoices(state),
      state: state.kind,
    };
  }
  if (state.kind === "needs_provider_check") {
    return {
      ...refundAttentionDetail(detail, state),
      choices: null,
      state: state.kind,
    };
  }
  return {
    ...detail,
    choices: null,
    reason: null,
    state: state.kind,
  };
};
