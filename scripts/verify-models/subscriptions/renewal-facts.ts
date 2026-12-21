import type { SubscribedRow } from "#db/subscriptions.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import type { OwnerCancel } from "#shared/subscriptions/cancellation.ts";
import type { ReportOutcome } from "#shared/subscriptions/record.ts";
import type { RenewalPass } from "./renewal-cases.ts";

/** Compare each invoice with both sets of stored legs, including their ids. */
export type InvoiceObservation = {
  attempt: string;
  invoice: string;
  amount: number;
  expectedAt: number;
  expectedGroup: string;
  foreign: boolean;
  reason: string | null;
  cashReference: string;
  saleReference: string;
  vatReference: string;
  before: readonly Transfer[];
  after: readonly Transfer[];
};

/** A snapshot is the row the caller read. A concurrent edit can change it
 * before the write. The two reads around the write follow the actual row. */
export type Operation = {
  attempt: string;
  snapshot: SubscribedRow;
  before: SubscribedRow;
  after: SubscribedRow;
  observed: RenewalPass["observed"];
  readStatus: RenewalPass["read"];
  outcome: string;
  report: ReportOutcome | OwnerCancel | undefined;
  otherMoneyUnchanged: boolean;
};

export type PassFacts = {
  invoices: InvoiceObservation[];
  operations: Operation[];
  reads: { ordinal: number; owner: string; target: string }[];
};
