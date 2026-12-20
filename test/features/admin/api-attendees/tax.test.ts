import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { transfersByAccount } from "#accounting/queries.ts";
import { getAttendeeRaw } from "#db/attendees/queries.ts";
import { settings } from "#db/settings.ts";
import { account } from "#shared/ledger/account.ts";
import { readTaxAssessments } from "#shared/tax/store.ts";
import type { TaxPolicy } from "#shared/tax/types.ts";
import {
  expectStaleEntryDraft,
  openEntry,
  postAttendeePayment,
} from "#test/integration/server/ledger/helpers.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  assertJson,
  expectApiError,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createBooking } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

describeWithEnv("Admin API booking tax", { db: true }, () => {
  it("returns and stores the full balance with added tax", async () => {
    await settings.update.tax({ mode: "add_to_total", rateBasisPoints: 2000 });
    const listing = await createTestListing({
      maxAttendees: 10,
      name: "Tax fair",
      unitPrice: 1000,
    });
    const created = await assertJson(createBooking(listing.id), 201, (body) =>
      expect(body.attendee.remaining_balance).toBe(1200),
    );
    expect(await getAttendeeRaw(created.attendee.id)).toMatchObject({
      remaining_balance: 1200,
    });
    expect(await accountBalance(account("attendee", created.attendee.id))).toBe(
      -1200,
    );
    expect(await accountBalance(account("tax", "vat"))).toBe(200);
  });

  let listingCount = 0;
  /** A booking on a fresh listing under one tax setting, with the adjustments. */
  const bookWithAdjustments = async (
    policy: TaxPolicy,
    unitPrice: number,
    adjustments: Record<string, unknown>[],
  ): Promise<Response> => {
    await settings.update.tax(policy);
    const listing = await createTestListing({
      maxAttendees: 10,
      name: `Taxed adjustment fair ${++listingCount}`,
      unitPrice,
    });
    return createBooking(listing.id, { adjustments });
  };
  const added: TaxPolicy = { mode: "add_to_total", rateBasisPoints: 2000 };
  const delivery = (amount: number) => ({
    amount,
    description: "Delivery",
    taxable: true,
  });

  it("taxes a taxable adjustment with the lines and keeps the others outside", async () => {
    // 134000 + 4560 + 18000 = 156560 net. Tax is 31312. The total is 187872.
    // The writeoff and the untaxed charge add -500.
    const created = await assertJson(
      bookWithAdjustments(added, 134000, [
        { ...delivery(4560), description: "Card fee" },
        delivery(18000),
        { amount: -1000, description: "Goodwill" },
        { amount: 500, description: "Untaxed charge" },
      ]),
      201,
      (body) => expect(body.attendee.remaining_balance).toBe(187372),
    );
    const id = created.attendee.id as number;
    expect(await accountBalance(account("attendee", id))).toBe(-187372);
    expect(await accountBalance(account("tax", "vat"))).toBe(31312);
    const [stored] = await readTaxAssessments([id]);
    expect(stored!.state.assessment).toMatchObject({
      basis: {
        charges: [{ gross: 4560 }, { gross: 18000 }],
        lines: [{ gross: 134000 }],
      },
      taxAmount: 31312,
      taxableTotal: 156560,
      total: 187872,
    });
    const charges = (await transfersByAccount(account("attendee", id)))
      .filter((leg) => leg.kind === "manual_attendee_charge")
      .map((leg) => leg.amount);
    expect(charges).toEqual([4560, 18000, 500]);
  });

  /** The id of a new booking, after checking what it owes. */
  const bookedId = async (
    policy: TaxPolicy,
    unitPrice: number,
    adjustments: Record<string, unknown>[],
    owed: number,
  ): Promise<number> => {
    const created = await assertJson(
      bookWithAdjustments(policy, unitPrice, adjustments),
      201,
      (body) => expect(body.attendee.remaining_balance).toBe(owed),
    );
    return created.attendee.id as number;
  };
  /** 100.00 of tickets and a taxed delivery of 20.00, with 20% tax inside the
   * prices. */
  const bookIncludedDelivery = () =>
    bookedId(
      { mode: "calculate_from_total", rateBasisPoints: 2000 },
      10000,
      [delivery(2000)],
      12000,
    );

  it("takes the tax out of a taxable adjustment when prices include tax", async () => {
    const id = await bookIncludedDelivery();
    const legs = await transfersByAccount(account("attendee", id));
    // 2000 of tax sits inside 12000. The delivery carries 333 of it.
    expect(
      legs.find((leg) => leg.kind === "manual_attendee_charge")?.amount,
    ).toBe(1667);
    expect(await accountBalance(account("attendee", id))).toBe(-12000);
    expect(await accountBalance(account("tax", "vat"))).toBe(2000);
  });

  it("a taxable adjustment adds nothing when the site charges no tax", async () => {
    await assertJson(
      bookWithAdjustments({ mode: "none" }, 1000, [delivery(250)]),
      201,
      (body) => expect(body.attendee.remaining_balance).toBe(1250),
    );
  });

  it("refuses a taxable writeoff and a taxable value that is not true or false", async () => {
    for (const [adjustment, message] of [
      [
        { ...delivery(-100), description: "Goodwill" },
        "adjustments[0].taxable only applies to a charge, not a writeoff",
      ],
      [
        { ...delivery(100), taxable: "yes" },
        "adjustments[0].taxable must be true or false",
      ],
    ] as const) {
      await expectApiError(
        bookWithAdjustments(added, 1000, [adjustment]),
        422,
        message,
      );
    }
  });

  /** The attendee's charge leg of this amount. */
  const chargeLeg = async (id: number, amount: number) => {
    const leg = (await transfersByAccount(account("attendee", id))).find(
      (candidate) =>
        candidate.kind === "manual_attendee_charge" &&
        candidate.amount === amount,
    );
    if (!leg) throw new Error(`The attendee holds no charge of ${amount}`);
    return leg;
  };
  /** What the booking owes, the VAT held, and its newest stored tax. */
  const bookingState = async (id: number) => {
    const stored = await readTaxAssessments([id]);
    const { state } = stored[stored.length - 1]!;
    return {
      charges: state.assessment.basis.charges,
      owed: -(await accountBalance(account("attendee", id))),
      revision: state.revision,
      vat: await accountBalance(account("tax", "vat")),
    };
  };
  /** The booking owes `owed`, the VAT holds `vat`, and its newest stored tax
   * is `revision` with charges of these gross amounts. */
  const expectBooking = async (
    id: number,
    grosses: number[],
    owed: number,
    revision: number,
    vat: number,
  ) =>
    expect(await bookingState(id)).toEqual({
      charges: grosses.map((gross) => ({ gross })),
      owed,
      revision,
      vat,
    });
  const entry = (legId: number, action: "edit" | "delete") =>
    `/admin/ledger/entries/${legId}/${action}`;
  const editPage = (legId: number) =>
    `${entry(legId, "edit")}?return_url=%2Fadmin%2Fledger`;
  const postChargeChange = async (
    legId: number,
    fields: Record<string, string>,
    action: "edit" | "delete" = "edit",
  ) =>
    adminFormPost(entry(legId, action), {
      ...(await openEntry(legId, action)),
      occurredAt: "2026-06-23T10:15",
      returnUrl: "/admin/ledger",
      ...fields,
    });
  /** Post an entry change from a page that showed revision 0, and expect it
   * to save. */
  const changeFromFirstPage = async (
    legId: number,
    action: "edit" | "delete",
    fields: Record<string, string>,
  ) => {
    const { response } = await postChargeChange(legId, fields, action);
    await expectFlashRedirect(
      "/admin/ledger",
      action === "edit" ? "Money change updated." : "Money change deleted.",
    )(response);
  };
  /** 100.00 of tickets with a taxed delivery of 10.00 and an untaxed 5.00, at
   * 20% added tax. */
  const bookTaxedAndUntaxed = () =>
    bookedId(
      added,
      10000,
      [delivery(1000), { amount: 500, description: "Handling" }],
      13700,
    );

  // The ledger stays append-only: the charge keeps its leg, and a tax change
  // carries the difference. An edit moves the leg's time, a delete does not.
  for (const change of [
    {
      action: "edit" as const,
      fields: { amount: "20.00" },
      leggedAt: "2026-06-23T10:15:00.000Z",
      // (100.00 + 20.00) plus 20% tax is 144.00. Handling adds 5.00.
      state: {
        charges: [{ gross: 2000 }],
        owed: 14900,
        revision: 1,
        vat: 2400,
      },
    },
    {
      action: "delete" as const,
      fields: { confirmIdentifier: "£10" },
      leggedAt: "unchanged",
      state: { charges: [{ gross: 0 }], owed: 12500, revision: 1, vat: 2000 },
    },
  ]) {
    it(`a taxed charge's ${change.action} works out the booking's tax again`, async () => {
      const id = await bookTaxedAndUntaxed();
      const taxed = await chargeLeg(id, 1000);
      await changeFromFirstPage(taxed.id, change.action, change.fields);
      expect(await bookingState(id)).toEqual(change.state);
      const leg = await chargeLeg(id, 1000);
      expect({
        id: leg.id,
        leggedAt:
          leg.occurredAt === taxed.occurredAt ? "unchanged" : leg.occurredAt,
      }).toEqual({ id: taxed.id, leggedAt: change.leggedAt });
    });
  }

  it("other charges, and a taxed charge at the same amount, add no tax revision", async () => {
    const id = await bookTaxedAndUntaxed();
    await postAttendeePayment(id, "3.00", "manual_attendee_charge");
    for (const [from, typed, to] of [
      [500, "7.00", 700],
      [300, "4.00", 400],
    ] as const) {
      const leg = await chargeLeg(id, from);
      await postChargeChange(leg.id, { amount: typed });
      expect((await chargeLeg(id, to)).id).toBe(leg.id);
    }
    await changeFromFirstPage((await chargeLeg(id, 1000)).id, "edit", {
      amount: "10.00",
    });
    await expectBooking(id, [1000], 14300, 0, 2200);
  });

  it("editing one taxed charge keeps the booking's other taxed charges", async () => {
    const id = await bookedId(
      added,
      10000,
      [delivery(1000), delivery(500)],
      13800,
    );
    await changeFromFirstPage((await chargeLeg(id, 500)).id, "edit", {
      amount: "7.00",
    });
    // (100.00 + 10.00 + 7.00) plus 20% tax is 140.40.
    expect(await bookingState(id)).toEqual({
      charges: [{ gross: 1000 }, { gross: 700 }],
      owed: 14040,
      revision: 1,
      vat: 2340,
    });
  });

  for (const amount of ["10.00", "20.00"]) {
    it(`a corrected draft cannot replace a later date and amount of ${amount}`, async () => {
      const id = await bookTaxedAndUntaxed();
      const taxed = await chargeLeg(id, 1000);
      const path = entry(taxed.id, "edit");
      const original = await openEntry(taxed.id);
      await changeFromFirstPage(taxed.id, "edit", { amount });
      const saved = await bookingState(id);
      await expectStaleEntryDraft(path, original);
      expect(await bookingState(id)).toEqual(saved);
      expect((await chargeLeg(id, 1000)).occurredAt).toBe(
        "2026-06-23T10:15:00.000Z",
      );
    });
  }

  it("a page from before a tax change saves nothing", async () => {
    const id = await bookTaxedAndUntaxed();
    const taxed = await chargeLeg(id, 1000);
    await changeFromFirstPage(taxed.id, "edit", { amount: "20.00" });
    const saved = await bookingState(id);
    const { entryVersion } = await openEntry(taxed.id);
    for (const taxRevision of ["0", ""]) {
      const { response } = await adminFormPost(entry(taxed.id, "edit"), {
        amount: "30.00",
        entryVersion: entryVersion!,
        occurredAt: "2026-06-23T10:15",
        returnUrl: "/admin/ledger",
        ...(taxRevision ? { taxRevision } : {}),
      });
      const html = await expectFormError(
        response,
        "This order's tax changed after you opened this page. Check the amount, then try again.",
        409,
      );
      expectIncludesAll(html, [
        `action="${entry(taxed.id, "edit")}"`,
        'name="returnUrl" type="hidden" value="/admin/ledger"',
        `name="taxRevision" type="hidden" value="${taxRevision}"`,
        'value="30.00"',
      ]);
    }
    expect(await bookingState(id)).toEqual(saved);
  });

  it("a taxed charge's page shows the amount that the tax counts", async () => {
    const taxed = await chargeLeg(await bookIncludedDelivery(), 1667);
    const html = await (await adminGet(editPage(taxed.id))).text();
    expectIncludesAll(html, [
      'value="20.00"',
      '<input name="taxRevision" type="hidden" value="0">',
      "This charge carries tax.",
      "Warning: This sets the charge to zero.",
      "Type the exact amount &quot;£20&quot; to confirm.",
    ]);
  });

  /** Post a new Ledger-tab entry for the attendee. */
  const addEntry = (id: number, fields: Record<string, string>) =>
    adminFormPost(`/admin/ledger/attendee/${id}/add`, {
      amount: "10.00",
      entryType: "manual_attendee_charge",
      occurredAt: "2026-06-23T10:15",
      returnUrl: "/admin/ledger",
      ...fields,
    });
  const addPage = (id: number) =>
    `/admin/ledger/attendee/${id}/add?return_url=%2Fadmin%2Fledger`;
  /** The booking order of the attendee's one stored tax. */
  const orderOf = async (id: number) =>
    (await readTaxAssessments([id]))[0]!.bookingGroup;

  it("adds a taxed extra amount at the booking's own tax, not today's setting", async () => {
    const id = await bookedId(added, 10000, [], 12000);
    await settings.update.tax({ mode: "none" });
    const order = await orderOf(id);
    expectIncludesAll(await (await adminGet(addPage(id))).text(), [
      "Tax on this amount",
      '<option selected value="">No tax</option>',
      `<option value="${order}">Tax at 20.00%, as on the order made `,
    ]);
    const { response } = await addEntry(id, { taxOrder: order });
    await expectFlashRedirect("/admin/ledger", "Money change added.")(response);
    await expectBooking(id, [1000], 13200, 1, 2200);
    // The new charge is a taxed charge, so its edit works out the tax again.
    await postChargeChange((await chargeLeg(id, 1000)).id, {
      amount: "20.00",
    });
    expect((await bookingState(id)).owed).toBe(14400);
  });

  it("a taxed extra amount inside tax-inclusive prices holds its share of the tax", async () => {
    const id = await bookedId(
      { mode: "calculate_from_total", rateBasisPoints: 2000 },
      10000,
      [],
      10000,
    );
    await addEntry(id, { amount: "12.00", taxOrder: await orderOf(id) });
    expect((await chargeLeg(id, 1000)).kind).toBe("manual_attendee_charge");
    await expectBooking(id, [1200], 11200, 1, 1867);
  });

  it("refuses tax on another kind of entry, and an order that is not on offer", async () => {
    const id = await bookedId(added, 10000, [], 12000);
    const order = await orderOf(id);
    const payment = await addEntry(id, {
      entryType: "manual_attendee_payment",
      taxOrder: order,
    });
    const draft = await expectFormError(
      payment.response,
      "Only an extra amount this customer needs to pay can carry tax. Choose No tax, or change the type.",
    );
    expectIncludesAll(draft, [
      `action="/admin/ledger/attendee/${id}/add"`,
      'name="returnUrl" type="hidden" value="/admin/ledger"',
      `<option selected value="${order}">`,
      'value="10.00"',
    ]);
    const stale = await addEntry(id, { taxOrder: "no-such-order" });
    const current = await expectFormError(
      stale.response,
      "This order's tax changed after you opened this page. Check the amount, then try again.",
      409,
    );
    expectIncludesAll(current, [
      `action="/admin/ledger/attendee/${id}/add"`,
      'name="returnUrl" type="hidden" value="/admin/ledger"',
    ]);
    expect((await bookingState(id)).revision).toBe(0);
  });

  it("offers no tax choice when no booking order charges tax", async () => {
    const id = await bookedId({ mode: "none" }, 10000, [], 10000);
    const html = await (await adminGet(addPage(id))).text();
    expect(html).not.toContain("Tax on this amount");
  });
});
