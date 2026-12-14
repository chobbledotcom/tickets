import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ProviderTransportError } from "#payment/transport-error.ts";
import { squareAnswer } from "#shared/square/wire.ts";

/** The error every unreadable Square answer raises, whichever answer it was. */
const refusalFrom = (read: () => unknown): ProviderTransportError => {
  let thrown: unknown;
  try {
    read();
  } catch (error) {
    thrown = error;
  }
  if (!(thrown instanceof ProviderTransportError)) {
    throw new Error("Expected the answer to be refused");
  }
  return thrown;
};

/** Prove one answer is refused, and refused as an answer we cannot read. */
const expectRefused = (read: () => unknown): void => {
  const error = refusalFrom(read);
  expect(error.detail.provider).toBe("square");
  expect(error.facts).toEqual({ malformed: true, statusCode: undefined });
};

type InvalidAnswers = readonly (readonly [string, Record<string, unknown>])[];

describe("squareAnswer", () => {
  describe("payment", () => {
    it("reads the fields the money boundary judges a payment by", () => {
      expect(
        squareAnswer.payment({
          payment: {
            amount_money: { amount: 5000, currency: "GBP" },
            id: "pay_1",
            order_id: "ord_1",
            refunded_money: { amount: 1500, currency: "GBP" },
            status: "COMPLETED",
          },
        }),
      ).toEqual({
        payment: {
          amountMoney: { amount: 5000n, currency: "GBP" },
          id: "pay_1",
          orderId: "ord_1",
          refundedMoney: { amount: 1500n, currency: "GBP" },
          status: "COMPLETED",
        },
      });
    });

    // Square leaves the refunded total off a payment nothing has come back on.
    // Absence is the answer, so it stays absent rather than becoming a zero.
    it("keeps absent money absent", () => {
      expect(
        squareAnswer.payment({ payment: { id: "pay_1", status: "PENDING" } }),
      ).toEqual({
        payment: {
          amountMoney: undefined,
          id: "pay_1",
          orderId: undefined,
          refundedMoney: undefined,
          status: "PENDING",
        },
      });
    });

    // A charge nothing has come back on states its refunded total as zero,
    // and zero is a figure Square gave rather than one it left out.
    it("reads a zero total as money Square stated", () => {
      expect(
        squareAnswer.payment({
          payment: {
            id: "pay_1",
            refunded_money: { amount: 0, currency: "GBP" },
            status: "COMPLETED",
          },
        }),
      ).toEqual({
        payment: {
          amountMoney: undefined,
          id: "pay_1",
          orderId: undefined,
          refundedMoney: { amount: 0n, currency: "GBP" },
          status: "COMPLETED",
        },
      });
    });

    it("reads an answer carrying no payment as none", () => {
      expect(squareAnswer.payment({})).toEqual({ payment: null });
    });

    const payments: InvalidAnswers = [
      ["no id", { status: "COMPLETED" }],
      ["a blank id", { id: "", status: "COMPLETED" }],
      ["an id with a space in it", { id: "pay 1", status: "COMPLETED" }],
      ["no status", { id: "pay_1" }],
      ["a blank status", { id: "pay_1", status: "" }],
      ["a blank order id", { id: "pay_1", order_id: "", status: "PAID" }],
    ];
    for (const [name, payment] of payments) {
      it(`refuses a payment with ${name}`, () => {
        expectRefused(() => squareAnswer.payment({ payment }));
      });
    }

    const amounts: InvalidAnswers = [
      ["only a currency", { currency: "GBP" }],
      ["only an amount", { amount: 100 }],
      ["a blank currency", { amount: 100, currency: "" }],
      ["a null amount", { amount: null, currency: "GBP" }],
      ["part of a penny", { amount: 10.5, currency: "GBP" }],
      ["a negative amount", { amount: -100, currency: "GBP" }],
      [
        "an amount past whole-number range",
        { amount: Number.MAX_SAFE_INTEGER + 1, currency: "GBP" },
      ],
    ];
    for (const [name, money] of amounts) {
      it(`refuses money stated as ${name}`, () => {
        expectRefused(() =>
          squareAnswer.payment({
            payment: { amount_money: money, id: "pay_1", status: "COMPLETED" },
          }),
        );
      });
    }
  });

  describe("order", () => {
    it("reads the order facts a checkout session is rebuilt from", () => {
      expect(
        squareAnswer.order({
          order: {
            created_at: "2026-08-24T10:00:00Z",
            id: "ord_1",
            metadata: { name: "Alice" },
            state: "COMPLETED",
            tenders: [
              { id: "t_1", payment_id: "pay_1" },
              { id: "t_2", payment_id: null },
              {},
            ],
            total_money: { amount: 750, currency: "GBP" },
          },
        }),
      ).toEqual({
        order: {
          createdAt: "2026-08-24T10:00:00Z",
          id: "ord_1",
          metadata: { name: "Alice" },
          state: "COMPLETED",
          tenders: [
            { paymentId: "pay_1" },
            { paymentId: undefined },
            { paymentId: undefined },
          ],
          totalMoney: { amount: 750n, currency: "GBP" },
        },
      });
    });

    // Nobody has paid yet, so there is no total to read. Null says that, where
    // a zero would say the order is free.
    it("reads an order with no total as a total nobody can read", () => {
      expect(squareAnswer.order({ order: { id: "ord_1" } })).toEqual({
        order: {
          createdAt: undefined,
          id: "ord_1",
          metadata: undefined,
          state: undefined,
          tenders: undefined,
          totalMoney: { amount: null, currency: null },
        },
      });
    });

    it("reads a tender with a blank payment as naming no payment", () => {
      expect(
        squareAnswer.order({
          order: { id: "ord_1", tenders: [{ id: "t_1", payment_id: "" }] },
        }),
      ).toEqual({
        order: {
          createdAt: undefined,
          id: "ord_1",
          metadata: undefined,
          state: undefined,
          tenders: [{ paymentId: undefined }],
          totalMoney: { amount: null, currency: null },
        },
      });
    });

    it("reads an answer carrying no order as none", () => {
      expect(squareAnswer.order({})).toEqual({ order: null });
    });

    const orders: InvalidAnswers = [
      ["no id", { state: "OPEN" }],
      ["a blank id", { id: "" }],
      [
        "a metadata value that is not text",
        { id: "ord_1", metadata: { a: 1 } },
      ],
      ["a metadata value left empty", { id: "ord_1", metadata: { a: null } }],
      ["a tender list that is not a list", { id: "ord_1", tenders: {} }],
      [
        "a total with no currency",
        { id: "ord_1", total_money: { amount: 750 } },
      ],
    ];
    for (const [name, order] of orders) {
      it(`refuses an order with ${name}`, () => {
        expectRefused(() => squareAnswer.order({ order }));
      });
    }
  });

  describe("paymentLink", () => {
    // Square sends a short and a long address for one checkout page. The long
    // one carries the whole order, so a buyer is sent there.
    it("prefers the long address over the short one", () => {
      expect(
        squareAnswer.paymentLink({
          payment_link: {
            created_at: "2026-09-29T12:00:00Z",
            id: "plink_1",
            long_url: "https://checkout.square.site/long",
            order_id: "ord_1",
            url: "https://square.link/short",
          },
        }),
      ).toEqual({
        createdAt: "2026-09-29T12:00:00Z",
        linkId: "plink_1",
        orderId: "ord_1",
        url: "https://checkout.square.site/long",
      });
    });

    it("takes the short address when Square sends only that", () => {
      expect(
        squareAnswer.paymentLink({
          payment_link: {
            created_at: "2026-09-29T12:00:00Z",
            id: "plink_1",
            order_id: "ord_1",
            url: "https://square.link/short",
          },
        }),
      ).toEqual({
        createdAt: "2026-09-29T12:00:00Z",
        linkId: "plink_1",
        orderId: "ord_1",
        url: "https://square.link/short",
      });
    });

    const links: InvalidAnswers = [
      ["names no link at all", {}],
      ["names no order", { payment_link: { url: "https://square.link/s" } }],
      ["names no address", { payment_link: { order_id: "ord_1" } }],
      [
        "names no creation time",
        { payment_link: { order_id: "ord_1", url: "https://square.link/s" } },
      ],
      [
        "names a creation time that is no real instant",
        {
          payment_link: {
            created_at: "2026-02-30T12:00:00Z",
            order_id: "ord_1",
            url: "https://square.link/s",
          },
        },
      ],
      [
        "leaves the long address blank",
        {
          payment_link: {
            long_url: "",
            order_id: "ord_1",
            url: "https://square.link/s",
          },
        },
      ],
      [
        "sends a blank long address next to the short one",
        {
          payment_link: {
            created_at: "2026-09-29T12:00:00Z",
            id: "plink_1",
            long_url: "",
            order_id: "ord_1",
            url: "https://square.link/s",
          },
        },
      ],
    ];
    for (const [name, body] of links) {
      it(`refuses an answer that ${name}`, () => {
        expectRefused(() => squareAnswer.paymentLink(body));
      });
    }
  });

  describe("locations", () => {
    it("reads each place a merchant takes money at", () => {
      expect(
        squareAnswer.locations({
          locations: [{ id: "L_1", name: "Main", status: "ACTIVE" }],
        }),
      ).toEqual({ locations: [{ id: "L_1", name: "Main", status: "ACTIVE" }] });
    });

    it("reads an account with no places as an empty list", () => {
      expect(squareAnswer.locations({})).toEqual({ locations: [] });
    });

    it("refuses a place whose name is not text", () => {
      expectRefused(() => squareAnswer.locations({ locations: [{ name: 7 }] }));
    });
  });

  describe("refund", () => {
    it("reads the refund the engine judges the money by", () => {
      expect(
        squareAnswer.refund({
          refund: {
            amount_money: { amount: 4200, currency: "GBP" },
            id: "ref_1",
            payment_id: "pay_1",
            status: "PENDING",
          },
        }),
      ).toEqual({
        refund: {
          amountMoney: { amount: 4200n, currency: "GBP" },
          paymentId: "pay_1",
          status: "PENDING",
        },
      });
    });

    const refunds: InvalidAnswers = [
      ["names no refund", {}],
      [
        "gives the refund no money",
        { refund: { id: "ref_1", payment_id: "pay_1", status: "COMPLETED" } },
      ],
      [
        "names no payment",
        {
          refund: {
            amount_money: { amount: 1, currency: "GBP" },
            id: "ref_1",
            status: "COMPLETED",
          },
        },
      ],
      [
        "uses a status we do not know",
        {
          refund: {
            amount_money: { amount: 1, currency: "GBP" },
            id: "ref_1",
            payment_id: "pay_1",
            status: "APPROVED",
          },
        },
      ],
    ];
    for (const [name, body] of refunds) {
      it(`refuses an answer that ${name}`, () => {
        expectRefused(() => squareAnswer.refund(body));
      });
    }
  });
});
