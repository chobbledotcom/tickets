import {
  ATTENDEE,
  BUSINESS_COST,
  COST,
  EXTERNAL,
  FEE_INCOME,
  isRowAccountType,
  isServiceCostAccountType,
  isSingletonAccountType,
  MODIFIER,
  REVENUE,
  type RowAccountType,
  type SingletonAccountType,
  TAX,
  WRITEOFF_TYPE,
} from "#accounting/accounts.ts";
import { isTransferKind, KIND, type TransferKind } from "#accounting/kinds.ts";
import {
  isManualLedgerEntryType,
  manualEntrySpecByType,
} from "#accounting/manual-entries.ts";
import { t } from "#i18n";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";

export type AccountCell = (account: AccountRef) => JSX.Element | string;

const humanAccountMatching = (
  transfer: Transfer,
  matches: (type: string) => boolean,
): AccountRef | null => {
  if (matches(transfer.source.type)) return transfer.source;
  if (matches(transfer.destination.type)) return transfer.destination;
  return null;
};

const humanAccount = (transfer: Transfer, type: string): AccountRef | null =>
  humanAccountMatching(transfer, (candidate) => candidate === type);

const sentenceWithAccount = (
  key: string,
  account: AccountRef | null,
  accountCell: AccountCell,
): JSX.Element =>
  account ? (
    <>
      {t(key)} {accountCell(account)}.
    </>
  ) : (
    <span>{t(key)}.</span>
  );

/** A sentence naming both accounts: optional lead-in words, then the money's
 * source, the joining words, and its destination. */
const linkedAccountsDescription =
  (leadKey: string | null, joinKey: string): DescriptionRule =>
  (transfer, accountCell) => (
    <>
      {leadKey === null ? "" : `${t(leadKey)} `}
      {accountCell(transfer.source)} {t(joinKey)}{" "}
      {accountCell(transfer.destination)}.
    </>
  );

const fallbackHumanDescription: DescriptionRule = linkedAccountsDescription(
  "admin.ledger.human.money_from",
  "admin.ledger.human.money_to",
);

/** The sentence for a leg whose tax side decides the wording: charged to the
 * tax account reads one way, a later correction the other. */
const taxFlowDescription =
  (
    humanKey: string,
    reductionKey: string,
    chargedToTax: (transfer: Transfer) => boolean,
  ): TransferPresentation["description"] =>
  (transfer) => <>{t(chargedToTax(transfer) ? humanKey : reductionKey)}</>;

const saleDescription: DescriptionRule = linkedAccountsDescription(
  null,
  "admin.ledger.human.booked",
);

const adjustmentDescription = (
  transfer: Transfer,
  accountCell: AccountCell,
): JSX.Element => {
  if (
    transfer.source.type === ATTENDEE &&
    transfer.destination.type === WRITEOFF_TYPE
  ) {
    return sentenceWithAccount(
      "admin.ledger.human.manual_attendee_charge",
      transfer.source,
      accountCell,
    );
  }
  if (
    transfer.source.type === WRITEOFF_TYPE &&
    transfer.destination.type === ATTENDEE
  ) {
    return sentenceWithAccount(
      "admin.ledger.human.manual_attendee_writeoff",
      transfer.destination,
      accountCell,
    );
  }
  if (transfer.source.type === WRITEOFF_TYPE) {
    return sentenceWithAccount(
      "admin.ledger.human.adjustment_increase",
      transfer.destination,
      accountCell,
    );
  }
  if (transfer.destination.type === WRITEOFF_TYPE) {
    return sentenceWithAccount(
      "admin.ledger.human.adjustment_reduce",
      transfer.source,
      accountCell,
    );
  }
  return fallbackHumanDescription(transfer, accountCell);
};

type DescriptionRule = (
  transfer: Transfer,
  accountCell: AccountCell,
) => JSX.Element;

type AmountRule = (transfer: Transfer) => number;

type TransferPresentation = {
  readonly amount: AmountRule;
  readonly description: DescriptionRule;
  readonly eventKey: string;
};

const positiveAmount: AmountRule = (transfer) => transfer.amount;
const negativeAmount: AmountRule = (transfer) => -transfer.amount;

const textDescription =
  (key: string): DescriptionRule =>
  () => <>{t(key)}</>;

const accountDescription =
  (key: string, accountType: string): DescriptionRule =>
  (transfer, accountCell) =>
    sentenceWithAccount(key, humanAccount(transfer, accountType), accountCell);

/**
 * A sentence that reads one way when the money went one direction and another
 * when it came back, naming the account either way.
 */
const eitherWayDescription =
  (
    accountType: string,
    wentOut: (transfer: Transfer) => boolean,
    outKey: string,
    backKey: string,
  ): DescriptionRule =>
  (transfer, accountCell) =>
    sentenceWithAccount(
      wentOut(transfer) ? outKey : backKey,
      humanAccount(transfer, accountType),
      accountCell,
    );

const serviceCostDescription: DescriptionRule = (transfer, accountCell) =>
  sentenceWithAccount(
    isServiceCostAccountType(transfer.source.type)
      ? "admin.ledger.human.service_cost"
      : "admin.ledger.human.service_cost_reduction",
    humanAccountMatching(transfer, isServiceCostAccountType),
    accountCell,
  );

const serviceCostAmount: AmountRule = (transfer) =>
  isServiceCostAccountType(transfer.source.type)
    ? -transfer.amount
    : transfer.amount;

const adjustmentAmount: AmountRule = (transfer) => {
  if (transfer.source.type === ATTENDEE) return transfer.amount;
  if (transfer.destination.type === ATTENDEE) return -transfer.amount;
  return transfer.destination.type === WRITEOFF_TYPE
    ? -transfer.amount
    : transfer.amount;
};

const modifierDescription = eitherWayDescription(
  MODIFIER,
  (transfer) => transfer.destination.type === MODIFIER,
  "admin.ledger.human.modifier_increase",
  "admin.ledger.human.modifier_reduce",
);

/** The signed amount for one destination type: positive for it, negative
 * otherwise. */
const signedAmountFor =
  (destination: typeof MODIFIER | typeof REVENUE | typeof TAX): AmountRule =>
  (transfer) =>
    transfer.destination.type === destination
      ? transfer.amount
      : -transfer.amount;

const modifierAmount = signedAmountFor(MODIFIER);
const taxSaleAmount = signedAmountFor(REVENUE);
const vatAmount = signedAmountFor(TAX);

const destinationEitherWay = (
  destination: typeof MODIFIER | typeof REVENUE,
  increaseKey: string,
  reduceKey: string,
) =>
  eitherWayDescription(
    destination,
    (transfer) => transfer.destination.type === destination,
    increaseKey,
    reduceKey,
  );

/* jscpd:ignore-start -- declarative tax/refund transfer description bindings */
const taxSaleDescription = destinationEitherWay(
  REVENUE,
  "admin.ledger.human.tax_sale_increase",
  "admin.ledger.human.tax_sale_reduce",
);

const taxModifierDescription = destinationEitherWay(
  MODIFIER,
  "admin.ledger.human.tax_modifier_increase",
  "admin.ledger.human.tax_modifier_reduce",
);

const refundTaxSaleDescription = destinationEitherWay(
  REVENUE,
  "admin.ledger.human.refund_tax_sale_increase",
  "admin.ledger.human.refund_tax_sale_reduce",
);

const refundTaxModifierDescription = destinationEitherWay(
  MODIFIER,
  "admin.ledger.human.refund_tax_modifier_increase",
  "admin.ledger.human.refund_tax_modifier_reduce",
);
/* jscpd:ignore-end */

/**
 * Every application-owned event chooses its detailed label, simple description,
 * and displayed amount together. Adding a KIND member cannot update only one.
 */
/* jscpd:ignore-start -- static transfer presentation dispatch table, not code */
const TRANSFER_PRESENTATION: Record<TransferKind, TransferPresentation> = {
  [KIND.adjustment]: {
    amount: adjustmentAmount,
    description: adjustmentDescription,
    eventKey: "admin.ledger.event.adjustment",
  },
  [KIND.fee]: {
    amount: positiveAmount,
    description: textDescription("admin.ledger.human.fee"),
    eventKey: "admin.ledger.event.fee",
  },
  [KIND.modifier]: {
    amount: modifierAmount,
    description: modifierDescription,
    eventKey: "admin.ledger.event.modifier",
  },
  [KIND.payment]: {
    amount: positiveAmount,
    description: accountDescription("admin.ledger.human.payment", ATTENDEE),
    eventKey: "admin.ledger.event.payment",
  },
  [KIND.refundCash]: {
    amount: negativeAmount,
    description: accountDescription("admin.ledger.human.refund_cash", ATTENDEE),
    eventKey: "admin.ledger.event.refund_cash",
  },
  [KIND.refundFee]: {
    amount: negativeAmount,
    description: textDescription("admin.ledger.human.refund_fee"),
    eventKey: "admin.ledger.event.refund_fee",
  },
  [KIND.refundManualAttendeeCharge]: {
    amount: negativeAmount,
    description: accountDescription(
      "admin.ledger.human.refund_manual_attendee_charge",
      ATTENDEE,
    ),
    eventKey: "admin.ledger.event.refund_manual_attendee_charge",
  },
  [KIND.refundManualAttendeeWriteoff]: {
    amount: positiveAmount,
    description: accountDescription(
      "admin.ledger.human.refund_manual_attendee_writeoff",
      ATTENDEE,
    ),
    eventKey: "admin.ledger.event.refund_manual_attendee_writeoff",
  },
  [KIND.refundModifier]: {
    amount: modifierAmount,
    description: modifierDescription,
    eventKey: "admin.ledger.event.refund_modifier",
  },
  [KIND.refundSale]: {
    amount: negativeAmount,
    description: accountDescription("admin.ledger.human.refund_sale", REVENUE),
    eventKey: "admin.ledger.event.refund_sale",
  },
  [KIND.refundVat]: {
    amount: vatAmount,
    description: taxFlowDescription(
      "admin.ledger.human.refund_vat",
      "admin.ledger.human.refund_vat_reduction",
      (transfer) => transfer.source.type === TAX,
    ),
    eventKey: "admin.ledger.event.refund_vat",
  },
  [KIND.reversal]: {
    amount: positiveAmount,
    description: fallbackHumanDescription,
    eventKey: "admin.ledger.event.reversal",
  },
  [KIND.sale]: {
    amount: positiveAmount,
    description: saleDescription,
    eventKey: "admin.ledger.event.sale",
  },
  [KIND.serviceCost]: {
    amount: serviceCostAmount,
    description: serviceCostDescription,
    eventKey: "admin.ledger.event.service_cost",
  },
  [KIND.taxSale]: {
    amount: taxSaleAmount,
    description: taxSaleDescription,
    eventKey: "admin.ledger.event.tax_sale",
  },
  [KIND.taxModifier]: {
    amount: modifierAmount,
    description: taxModifierDescription,
    eventKey: "admin.ledger.event.tax_modifier",
  },
  [KIND.refundTaxSale]: {
    amount: taxSaleAmount,
    description: refundTaxSaleDescription,
    eventKey: "admin.ledger.event.refund_tax_sale",
  },
  [KIND.refundTaxModifier]: {
    amount: modifierAmount,
    description: refundTaxModifierDescription,
    eventKey: "admin.ledger.event.refund_tax_modifier",
  },
  [KIND.vat]: {
    amount: vatAmount,
    description: taxFlowDescription(
      "admin.ledger.human.vat",
      "admin.ledger.human.vat_reduction",
      (transfer) => transfer.destination.type === TAX,
    ),
    eventKey: "admin.ledger.event.vat",
  },
};
/* jscpd:ignore-end */

const presentationFor = (transfer: Transfer): TransferPresentation => {
  const { kind } = transfer;
  if (kind !== undefined && isTransferKind(kind)) {
    return TRANSFER_PRESENTATION[kind];
  }
  if (kind !== undefined && isManualLedgerEntryType(kind)) {
    const spec = manualEntrySpecByType[kind];
    return {
      amount: (row) => spec.amountSign * row.amount,
      description: accountDescription(spec.descriptionKey, spec.accountType),
      eventKey: spec.eventKey,
    };
  }
  return {
    amount: positiveAmount,
    description: fallbackHumanDescription,
    // Stored kinds are opaque. An unknown value must never become user copy.
    eventKey: kind ? "admin.ledger.event.unknown" : "admin.ledger.event.none",
  };
};

export const transferEventLabel = (transfer: Transfer): string =>
  t(presentationFor(transfer).eventKey);

/** The operator's own description suffix for an owner-entered entry, or ""
 * when the leg carries none or is not an owner-entered entry. The loader
 * decrypts the memo before the template renders it. */
export const ledgerEntryMemo = (transfer: Transfer): string => {
  if (!transfer.memo || !isManualLedgerEntryType(transfer.kind ?? ""))
    return "";
  return ` ${transfer.memo}.`;
};

export const humanDescription = (
  transfer: Transfer,
  accountCell: AccountCell,
): JSX.Element => presentationFor(transfer).description(transfer, accountCell);

/** How one simple-view row changed the business figure it describes. */
export const humanAmount = (transfer: Transfer): number =>
  presentationFor(transfer).amount(transfer);

const isReversedAccount = (account: AccountRef): boolean =>
  account.type === ATTENDEE || isServiceCostAccountType(account.type);

/** Show attendee debts and servicing costs in the direction people expect. */
export const shownFigure = (value: number, account: AccountRef): number =>
  isReversedAccount(account) && value !== 0 ? -value : value;

/** The label for the final balance of one account kind. */
type StatementAccountType = RowAccountType | SingletonAccountType;

/* jscpd:ignore-start -- static balance label lookup table, not code */
const STATEMENT_BALANCE_KEYS: Record<StatementAccountType, string> = {
  [ATTENDEE]: "admin.ledger.amount_owed",
  [BUSINESS_COST]: "admin.ledger.total_costs",
  [COST]: "admin.ledger.total_costs",
  [EXTERNAL]: "admin.ledger.balance",
  [FEE_INCOME]: "admin.ledger.balance",
  [MODIFIER]: "admin.ledger.balance",
  [REVENUE]: "admin.ledger.income_balance",
  [TAX]: "admin.ledger.balance",
  [WRITEOFF_TYPE]: "admin.ledger.balance",
};
/* jscpd:ignore-end */

const isStatementAccountType = (type: string): type is StatementAccountType =>
  isRowAccountType(type) || isSingletonAccountType(type);

export const statementBalanceKey = (account: AccountRef): string =>
  isStatementAccountType(account.type)
    ? STATEMENT_BALANCE_KEYS[account.type]
    : "admin.ledger.balance";
