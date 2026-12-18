/** A free-text question that asks once for each listing. The owner adds it on
 * the questions page. A buyer who books two listings gives one answer for
 * each. The owner reads each answer, with its listing, on the attendee's page.
 * A paid order carries the answers through the sealed order, not through
 * Stripe. The booking form's fields and refusals are in
 * line-form.test.ts. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import {
  deliverPayment,
  useCardShop,
} from "#test/blackbox/bookings/card-shop.ts";
import {
  type AnswerLevel,
  addDiscos,
  addQuestion,
  answerOnDate,
  attendeeIds,
  attendeePage,
  book,
  datedBuyer,
  fieldFor,
  openDailyFair,
  openDiscos,
  type PupilShop,
  pupilNames,
  textOf,
  ticketNames,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";
import { createApp, type Fields, inProcess } from "#test/blackbox/driver.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const HEADING = t("attendee_detail.line_answers");

const BOTH_NAMES = `${HEADING} Pupil name (Disco A) Ava Pupil name (Disco B) Ben`;

/** Paid orders of two places on each disco: the level the question asks at,
 * the answers the parent types, what the attendee page then shows, and each
 * answer the page keeps once the question is deleted. */
const PAID_ORDERS: [
  AnswerLevel,
  (shop: PupilShop) => Fields,
  string,
  string[],
][] = [
  [
    "listing",
    (shop) => pupilNames(shop, "Ava", "Ben"),
    BOTH_NAMES,
    ["Ava", "Ben"],
  ],
  [
    "quantity",
    (shop) => ticketNames(shop, ["Ava", "Amy"], ["Ben", "Bo"]),
    `${HEADING} Pupil name (Disco A, item 1) Ava Pupil name (Disco A, item 2) Amy Pupil name (Disco B, item 1) Ben Pupil name (Disco B, item 2) Bo`,
    ["Ava", "Amy", "Ben", "Bo"],
  ],
];

describeWithEnv(
  "a question that asks once for each listing",
  { db: true },
  () => {
    const cards = useCardShop();

    it("a free order keeps one answer for each listing, and the attendee page shows each with its listing", async () => {
      const shop = await withPupilName(await openDiscos());

      const booked = await book(shop, [2, 2], pupilNames(shop, "Ava", "Ben"));

      expect(booked.status).toBe(302);
      const page = await attendeePage(shop);
      expect(page).toContain(BOTH_NAMES);
      expect(page).not.toContain("Pupil name (Disco A) Ben");
    });

    const bookDiscosWithPupils = async () => {
      const shop = await withPupilName(await openDiscos());
      await book(shop, [1, 1], pupilNames(shop, "Ava", "Ben"));
      const [id] = await attendeeIds(shop.api, shop.discoA);
      return { id, shop };
    };

    it("a changed listing answer shows the answer given at booking beside the current answer", async () => {
      const { id, shop } = await bookDiscosWithPupils();

      const saved = await shop.owner.submit(
        `/admin/attendees/${id}/edit`,
        { [`${fieldFor(shop.question, shop.discoA)}_at`]: "Amy" },
        `/admin/attendees/${id}`,
      );

      expect(saved.status).toBe(302);
      expect(await attendeePage(shop)).toContain(
        "Pupil name (Disco A) Amy Changed. At order: &quot;Ava&quot;. Pupil name (Disco B) Ben",
      );
    });

    it("marks an answer added after an API booking as blank at booking", async () => {
      const shop = await withPupilName(await openDiscos());
      const id = await addBooking(shop.api, shop.discoA, {
        name: "PTA Parent",
      });
      expect(await attendeePage(shop)).not.toContain(HEADING);

      const edited = await shop.api.put(`/api/admin/attendees/${id}`, {
        answers: [
          {
            freeText: "Amy",
            line: { listing_id: shop.discoA.id },
            questionId: shop.question,
          },
        ],
      });

      expect(edited.status).toBe(200);
      expect(await attendeePage(shop)).toContain(
        "Pupil name (Disco A) Amy Changed. At order: no answer.",
      );
    });

    for (const replace of [false, true]) {
      it(`keeps the original after a merge ${replace ? "replaces" : "moves"} a line`, async () => {
        const shop = await withPupilName(await openDiscos());
        const sourceToken = "source-line-history";
        const targetId = await addBooking(
          shop.api,
          replace ? shop.discoA : shop.discoB,
          { name: "PTA Parent" },
        );
        const answer = {
          freeText: "Ava",
          line: { listing_id: shop.discoA.id },
          questionId: shop.question,
        };
        const created = await shop.api.post("/api/admin/attendees", {
          answers: [answer],
          email: "buyer@example.com",
          lines: [{ listingId: shop.discoA.id, quantity: 1 }],
          name: "PTA Parent",
          ticketToken: sourceToken,
        });
        expect(created.status).toBe(201);
        const ids = await attendeeIds(shop.api, shop.discoA);
        const sourceId = requireValue(
          ids.find((id) => id !== targetId),
          "The merge has no source booking",
        );
        const edited = await shop.api.put(`/api/admin/attendees/${sourceId}`, {
          answers: [{ ...answer, freeText: "Amy" }],
        });
        expect(edited.status).toBe(200);

        const target = `/admin/attendees/${targetId}`;
        const merged = await shop.owner.submit(
          `${target}/actions?token=${sourceToken}`,
          replace
            ? { [`booking${shop.discoA.id}:null:0:0`]: "take_source" }
            : {},
          `${target}/merge`,
        );
        expect(merged.status).toBe(302);
        expect(await attendeeIds(shop.api, shop.discoA)).toEqual([targetId]);
        expect(textOf((await shop.owner.get(target)).html)).toContain(
          "Pupil name (Disco A) Amy Changed. At order: &quot;Ava&quot;.",
        );
      });
    }

    it("an API booking keeps a different original for each date on the same listing", async () => {
      const shop = await openDailyFair("Listing note", "listing");
      const { fair: listing, question: questionId } = shop;
      const created = await shop.api.post(
        "/api/admin/attendees",
        datedBuyer(questionId, listing),
      );
      expect(created.status).toBe(201);
      const [id] = await attendeeIds(shop.api, listing);

      const edited = await shop.api.put(`/api/admin/attendees/${id}`, {
        answers: [answerOnDate(questionId, listing, "2027-01-04", "New note")],
      });

      expect(edited.status).toBe(200);
      const history = await attendeePage(shop, listing);
      expect(history).toContain(
        "Listing note (Daily Fair, Saturday 2 January 2027) Day 1",
      );
      expect(history).toContain(
        "Listing note (Daily Fair, Monday 4 January 2027) New note Changed. At order: &quot;Day 2&quot;.",
      );
    });

    it("a free order needs no answer for a listing that it does not book, and refuses one typed for it", async () => {
      const shop = await withPupilName(await openDiscos());
      const buyer = createApp(inProcess);

      const sent = await book(
        shop,
        [1, 0],
        pupilNames(shop, "Ava", "Ben"),
        buyer,
      );
      const page = await buyer.get(
        requireValue(sent.location, "The booking form sent the parent nowhere"),
      );
      const kept = await book(shop, [1, 0], pupilNames(shop, "Ava", ""));

      expect(textOf(page.html)).toContain(
        "You did not order this, so clear its answer: Pupil name (Disco B)",
      );
      expect(kept.status).toBe(302);
      expect(await attendeePage(shop)).toContain(
        `${HEADING} Pupil name (Disco A) Ava`,
      );
    });

    it("a removed listing still shows the answer given at booking", async () => {
      const { id, shop } = await bookDiscosWithPupils();
      await shop.owner.submit(
        `/admin/attendees/${id}/edit`,
        { [`${fieldFor(shop.question, shop.discoB)}_at`]: "Bo" },
        `/admin/attendees/${id}`,
      );

      const saved = await shop.owner.submit(
        `/admin/attendees/${id}/edit`,
        { delete_removed_answers: "1", qty1: "0" },
        `/admin/attendees/${id}`,
      );

      expect(saved.status).toBe(302);
      expect(await attendeeIds(shop.api, shop.discoB)).toEqual([]);
      const history = await attendeePage(shop);
      expect(history).not.toContain("Pupil name (Disco B) Bo");
      expect(history).toContain(
        "Pupil name (Disco A) Ava Pupil name (Disco B) Ben No longer in the order",
      );
    });

    for (const [level, answers, shown, typed] of PAID_ORDERS) {
      it(`a paid order asked ${level} keeps the answers out of Stripe, and the webhook files each against its line`, async () => {
        const cardShop = await cards.open();
        const shop = await withPupilName(
          await addDiscos(cardShop.owner, cardShop.api, 500),
          undefined,
          level,
        );

        const sent = await book(shop, [2, 2], answers(shop));
        const checkout = requireValue(
          cardShop.fake.checkouts.at(-1),
          "The app opened no checkout",
        );

        expect(sent.location).toMatch(/^https:\/\/checkout\.stripe\.test\//);
        expect(checkout.amountTotal).toBe(2000);
        expect(Object.keys(checkout.metadata).toSorted()).toEqual([
          "_origin",
          "bundle",
          "listing",
          "price_proof",
        ]);
        expect(await attendeeIds(shop.api, shop.discoA)).toEqual([]);
        expect((await deliverPayment(cardShop, checkout)).status).toBe(200);
        expect(await attendeePage(shop)).toContain(shown);

        const deleted = await shop.owner.submit(
          `/admin/questions/${shop.question}/delete`,
          { confirmIdentifier: "Pupil name" },
        );
        expect(deleted.status).toBe(302);
        const history = await attendeePage(shop);
        expect(history.replaceAll(" This question was deleted.", "")).toContain(
          shown,
        );
        for (const answer of typed) {
          expect(history).toContain(`${answer} This question was deleted.`);
        }
      });
    }

    it("the attendee page shows the answers in the order of the questions that the owner set", async () => {
      const shop = await withPupilName(await openDiscos());
      const allergy = await addQuestion(shop.owner, "Allergy", "listing");
      await shop.owner.submit(
        "/admin/questions",
        { anchor: String(shop.question) },
        `/admin/questions/${allergy}/move-before`,
      );

      await book(shop, [1, 1], {
        ...pupilNames(shop, "Ava", "Ben"),
        [fieldFor(allergy, shop.discoA)]: "Nuts",
        [fieldFor(allergy, shop.discoB)]: "None",
      });

      expect(await attendeePage(shop)).toContain(
        `${HEADING} Allergy (Disco A) Nuts Allergy (Disco B) None Pupil name (Disco A) Ava Pupil name (Disco B) Ben`,
      );
    });

    it("a choice question that asks once for the booking keeps that level", async () => {
      const { api, owner } = await openDiscos();
      await owner.submit("/admin/features/questions", { enabled: "true" });

      const added = await owner.submit(
        "/admin/questions/new",
        { answerLevel: "booking", displayType: "radio", text: "Size" },
        "/admin/questions",
      );
      const id = added.location?.match(/\/admin\/questions\/(\d+)/)?.[1];
      const row = await api.get(`/api/admin/questions/${id}`);

      expect(row.body).toMatchObject({
        question: { answer_level: "booking", display_type: "radio" },
      });
    });

    it("an attendee with no answer for a listing has no such section", async () => {
      const discos = await openDiscos();
      await addBooking(discos.api, discos.discoA, { name: "Walk In" });

      expect(await attendeePage(discos)).not.toContain(HEADING);
    });

    it("the Edit tab pre-fills each booked listing's answer without adding booking-level fields for it", async () => {
      const shop = await withPupilName(await openDiscos());
      const note = await addQuestion(shop.owner, "Note", "booking");
      await book(shop, [1, 0], {
        ...pupilNames(shop, "Ava", null),
        [`question${note}`]: "Nut allergy",
      });
      const [id] = await attendeeIds(shop.api, shop.discoA);

      const form = await shop.owner.get(
        `/admin/attendees/${requireValue(id, "Disco A has no booking")}/edit`,
      );

      expect(form.html).toContain(`name="question${note}"`);
      expect(form.html).toContain(
        `name="${fieldFor(shop.question, shop.discoA)}_at"`,
      );
      expect(form.html).not.toContain(
        `name="${fieldFor(shop.question, shop.discoB)}_at"`,
      );
      expect(form.html).not.toContain(`name="question${shop.question}"`);
    });
  },
);
