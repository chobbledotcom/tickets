import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { providerDetail, transportError } from "#payment/transport-error.ts";
import { sumupApi } from "#shared/sumup/index.ts";
import {
  makeSumupClient,
  setupSumupSuite,
  withSumupClient,
} from "#test-utils/sumup.ts";

describe("sumup transactions", () => {
  const { errorSpy, loggedDebug } = setupSumupSuite();

  const transactionWire = (over: Record<string, unknown> = {}) => ({
    amount: 10,
    currency: "GBP",
    id: "txn",
    merchant_code: "MC123",
    status: "SUCCESSFUL",
    ...over,
  });

  const expectTransactionBody = (
    body: unknown,
    expected: Awaited<ReturnType<typeof sumupApi.readTransactionMoney>>,
  ): Promise<void> =>
    withSumupClient(
      makeSumupClient({ txnGet: () => Promise.resolve(body) }),
      async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual(expected);
      },
    );

  describe("readTransactionMoney", () => {
    it("reports missing configuration without calling SumUp", async () => {
      settings.setForTest({ sumup_merchant_code: "" });
      await withSumupClient(makeSumupClient({}), async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual({
          reason: "not_configured",
          status: "unavailable",
        });
      });
    });

    it("reports an absent client as missing configuration", async () => {
      await withSumupClient(null, async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual({
          reason: "not_configured",
          status: "unavailable",
        });
      });
    });

    it("reports the money taken and keeps only the refund events", async () => {
      const client = makeSumupClient({
        txnGet: () =>
          Promise.resolve(
            transactionWire({
              transaction_events: [
                { amount: 10, event_type: "PAYOUT", status: "PAID_OUT" },
                { amount: 4, event_type: "REFUND", status: "REFUNDED" },
              ],
            }),
          ),
      });
      await withSumupClient(client, async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual({
          resource: {
            amount: 10,
            currency: "GBP",
            refundEvents: [{ amount: 4, status: "REFUNDED" }],
          },
          status: "found",
        });
      });
    });

    it("reports no refund events when the transaction lists none", async () => {
      const client = makeSumupClient({
        txnGet: () => Promise.resolve(transactionWire()),
      });
      await withSumupClient(client, async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual({
          resource: { amount: 10, currency: "GBP", refundEvents: [] },
          status: "found",
        });
      });
    });

    it("refuses a refunded transaction without refund event evidence", async () => {
      await expectTransactionBody(transactionWire({ status: "REFUNDED" }), {
        reason: "missing_documented_resource",
        status: "invalid",
      });
    });

    it("uses a refunded transaction's real refund event evidence", async () => {
      await expectTransactionBody(
        transactionWire({
          status: "REFUNDED",
          transaction_events: [
            { amount: 10, event_type: "REFUND", status: "REFUNDED" },
          ],
        }),
        {
          resource: {
            amount: 10,
            currency: "GBP",
            refundEvents: [{ amount: 10, status: "REFUNDED" }],
          },
          status: "found",
        },
      );
    });

    // Missing money stays missing for the money adapter to name precisely.
    it("passes a missing amount and currency through untouched", async () => {
      const client = makeSumupClient({
        txnGet: () =>
          Promise.resolve(
            transactionWire({
              amount: undefined,
              currency: undefined,
            }),
          ),
      });
      await withSumupClient(client, async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual({
          resource: {
            amount: undefined,
            currency: undefined,
            refundEvents: [],
          },
          status: "found",
        });
      });
    });

    it("refuses a malformed transaction container", async () => {
      await expectTransactionBody(
        transactionWire({ transaction_events: "not a list" }),
        {
          reason: "malformed_response",
          status: "invalid",
        },
      );
    });

    for (const [name, fields, reason] of [
      ["another transaction", { id: "txn_other" }, "mismatched_id"],
      ["another account", { merchant_code: "OTHER" }, "mismatched_account"],
      ["a pending transaction", { status: "PENDING" }, "unsupported_status"],
      ["a failed transaction", { status: "FAILED" }, "unsupported_status"],
    ] as const) {
      it(`refuses ${name}`, async () => {
        const client = makeSumupClient({
          txnGet: () => Promise.resolve(transactionWire(fields)),
        });
        await withSumupClient(client, async () => {
          expect(await sumupApi.readTransactionMoney("txn")).toEqual({
            reason,
            status: "invalid",
          });
        });
      });
    }

    for (const field of ["id", "merchant_code", "status"] as const) {
      it(`refuses a transaction missing ${field}`, async () => {
        await expectTransactionBody(transactionWire({ [field]: undefined }), {
          reason: "missing_documented_resource",
          status: "invalid",
        });
      });
    }

    it("refuses an event with no type instead of dropping it", async () => {
      await expectTransactionBody(
        transactionWire({
          transaction_events: [{ amount: 10, status: "REFUNDED" }],
        }),
        {
          reason: "missing_documented_resource",
          status: "invalid",
        },
      );
    });

    it("refuses an event type SumUp does not document", async () => {
      await expectTransactionBody(
        transactionWire({
          transaction_events: [
            { amount: 10, event_type: "UNKNOWN", status: "SUCCESSFUL" },
          ],
        }),
        {
          reason: "malformed_response",
          status: "invalid",
        },
      );
    });

    it("refuses a chargeback event instead of treating it as refundable", async () => {
      const client = makeSumupClient({
        txnGet: () =>
          Promise.resolve(
            transactionWire({
              transaction_events: [
                { amount: 10, event_type: "CHARGE_BACK", status: "SUCCESSFUL" },
              ],
            }),
          ),
      });
      await withSumupClient(client, async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual({
          reason: "unsupported_status",
          status: "invalid",
        });
      });
    });

    it("accepts a documented payout deduction without treating it as a refund", async () => {
      await expectTransactionBody(
        transactionWire({
          transaction_events: [
            {
              amount: 2,
              event_type: "PAYOUT_DEDUCTION",
              status: "PAID_OUT",
            },
          ],
        }),
        {
          resource: { amount: 10, currency: "GBP", refundEvents: [] },
          status: "found",
        },
      );
    });

    it("passes a failed read through SumUp failure classification", async () => {
      const client = makeSumupClient({
        txnGet: () =>
          Promise.reject(
            transportError.answered(providerDetail.sumup(), 404, "missing"),
          ),
      });
      await withSumupClient(client, async () => {
        expect(await sumupApi.readTransactionMoney("txn")).toEqual({
          status: "missing",
        });
        // The log has to name the transaction read, not some other read.
        expect(loggedDebug("Transaction read answered 404")).toBe(true);
      });
    });

    it("does not disguise an internal read error as a network failure", async () => {
      const failure = new Error("broken adapter");
      const client = makeSumupClient({
        txnGet: () => Promise.reject(failure),
      });
      await withSumupClient(client, async () => {
        await expect(sumupApi.readTransactionMoney("txn")).rejects.toBe(
          failure,
        );
      });
    });
  });

  describe("refundTransaction", () => {
    it("does not send without a merchant code", async () => {
      settings.setForTest({ sumup_merchant_code: "" });
      await withSumupClient(makeSumupClient({}), async () => {
        expect(await sumupApi.refundTransaction("txn")).toEqual({
          kind: "not_sent",
          reason: "not_configured",
        });
      });
      expect(errorSpy.contains("SumUp merchant code")).toBe(true);
    });

    it("reports a submitted refund without calling it completed", async () => {
      const calls: [string, string][] = [];
      const client = makeSumupClient({
        refund: (mc, id) => {
          calls.push([mc, id]);
          return Promise.resolve();
        },
      });
      await withSumupClient(client, async () => {
        expect(await sumupApi.refundTransaction("txn_r")).toEqual({
          kind: "sent",
        });
        expect(calls[0]).toEqual(["MC123", "txn_r"]);
      });
    });

    it("does not send when the client is unavailable", async () => {
      await withSumupClient(null, async () => {
        expect(await sumupApi.refundTransaction("txn")).toEqual({
          kind: "not_sent",
          reason: "not_configured",
        });
      });
    });

    it("reports an authoritative refusal", async () => {
      const client = makeSumupClient({
        refund: () =>
          Promise.reject(
            transportError.answered(providerDetail.sumup(), 422, "refused"),
          ),
      });
      await withSumupClient(client, async () => {
        expect(await sumupApi.refundTransaction("txn")).toEqual({
          kind: "rejected",
          reason: "rejected",
        });
      });
    });

    it("does not disguise an internal refund error", async () => {
      const failure = new Error("broken adapter");
      const client = makeSumupClient({
        refund: () => Promise.reject(failure),
      });
      await withSumupClient(client, async () => {
        await expect(sumupApi.refundTransaction("txn")).rejects.toBe(failure);
      });
    });
  });
});
