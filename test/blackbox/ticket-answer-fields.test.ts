/** The booking page fields of a question that asks once for each ticket. The
 * page sends a field only for each ticket that a line takes when it opens,
 * and the page script adds or removes a field when the buyer changes a
 * count. */

import { expect } from "@std/expect";
import { afterEach, it as test } from "@std/testing/bdd";
import { initQuestionVisibility } from "#src/ui/client/admin/custom-question-visibility.ts";
import {
  addGlowPack,
  addPartyPack,
  addQuestion,
  bookAndRead,
  type Discos,
  fieldFor,
  openDiscos,
  type PupilShop,
  ticketNames,
  withPupilName,
} from "#test/blackbox/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, type SeededListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDomInstaller,
  fireEvent,
  requireElement,
  requireElements,
} from "#test-utils/happy-dom.ts";

/** Each ticket field that the page shows, as its name and the value it
 * holds. The blank template that the page script copies is not a field. */
const ticketFields = (html: string): [string, string][] =>
  [
    ...html
      .replace(/<template>[\s\S]*?<\/template>/g, "")
      .matchAll(/name="(question\d+_line[^"]+)" type="text" value="([^"]*)"/g),
  ].map(([, name, value]) => [name!, value!]);

/** The blank fields of a line's first tickets. */
const blankTickets = (
  question: number,
  listing: SeededListing,
  count: number,
  parent?: SeededListing,
): [string, string][] =>
  Array.from({ length: count }, (_, at) => [
    fieldFor(question, listing, { parent, ticket: at + 1 }),
    "",
  ]);

/** The booking page of both discos. */
const bothDiscos = ({ discoA, discoB }: Discos): string =>
  `/ticket/${discoA.slug}+${discoB.slug}`;

/** A free listing that takes up to `most` tickets in one order. */
const addFreeListing = (
  { api }: Discos,
  name: string,
  most: number,
): Promise<SeededListing> =>
  addListing(api, {
    max_attendees: 100,
    max_quantity: most,
    name,
    unit_price: 0,
  });

/** Two free children that a buyer can add under `parent`. */
const addTwoChildren = async (
  shop: Discos,
  parent: SeededListing,
): Promise<SeededListing[]> => {
  const children = [
    await addFreeListing(shop, "Glow Pack", 5),
    await addFreeListing(shop, "Face Paint", 5),
  ];
  await shop.api.put(`/api/admin/listings/${parent.id}`, {
    child_listing_ids: children.map(({ id }) => id),
  });
  return children;
};

const ticketShop = async (): Promise<PupilShop> =>
  withPupilName(await openDiscos(), undefined, "quantity");

/** A disco of `places` alone on its page, with a question for each ticket. */
const soloTicketDisco = async (name: string, places: number) => {
  const shop = await openDiscos();
  const listing = await addFreeListing(shop, name, places);
  const question = await addQuestion(
    shop.owner,
    "Pupil name",
    "quantity",
    listing,
  );
  return { listing, question };
};

describeWithEnv(
  "the fields of a question that asks for each ticket",
  { db: true },
  () => {
    const dom = createDomInstaller(["Event"]);
    afterEach(() => dom.cleanup());

    test("a page that opens with one ticket of a line capped at 100 sends one field for that line", async () => {
      const { listing: big, question } = await soloTicketDisco(
        "Big Disco",
        100,
      );

      const page = await createApp(inProcess).get(
        `/ticket/${big.slug}?q_${big.id}=1`,
      );

      expect(page.html).toContain('<option value="100">100</option>');
      expect(ticketFields(page.html)).toEqual(blankTickets(question, big, 1));
    });

    test("a page that opens with no tickets sends no field", async () => {
      const shop = await ticketShop();

      const page = await createApp(inProcess).get(bothDiscos(shop));

      expect(ticketFields(page.html)).toEqual([]);
    });

    test("a page that hides the count sends the field of its one ticket", async () => {
      const { listing: single, question } = await soloTicketDisco(
        "Solo Disco",
        1,
      );

      const page = await createApp(inProcess).get(`/ticket/${single.slug}`);

      expect(ticketFields(page.html)).toEqual(
        blankTickets(question, single, 1),
      );
    });

    test("a refused order of three tickets shows a field for each ticket, with the typed answers", async () => {
      const shop = await ticketShop();

      const page = await bookAndRead(
        shop,
        [3, 0],
        ticketNames(shop, ["Ava", "Amy"]),
      );

      expect(ticketFields(page)).toEqual([
        [fieldFor(shop.question, shop.discoA, { ticket: 1 }), "Ava"],
        [fieldFor(shop.question, shop.discoA, { ticket: 2 }), "Amy"],
        [fieldFor(shop.question, shop.discoA, { ticket: 3 }), ""],
      ]);
    });

    test("a package page opens with a field for each ticket of its first pack", async () => {
      const shop = await ticketShop();
      const pack = await addPartyPack(shop, [shop.discoA], { quantity: 2 });

      const page = await createApp(inProcess).get(`/ticket/${pack.slug}`);

      expect(ticketFields(page.html)).toEqual(
        Array.from({ length: 2 }, (_, at) => [
          fieldFor(shop.question, shop.discoA, {
            packageId: pack.id,
            ticket: at + 1,
          }),
          "",
        ]),
      );
    });

    test("a sole child opens with a field for each ticket of its parent", async () => {
      const discos = await openDiscos();
      const glow = await addGlowPack(discos, [discos.discoA]);
      const shop = await withPupilName(discos, undefined, "quantity");

      const page = await createApp(inProcess).get(
        `${bothDiscos(shop)}?q_${shop.discoA.id}=2`,
      );

      expect(ticketFields(page.html)).toEqual([
        ...blankTickets(shop.question, shop.discoA, 2),
        ...blankTickets(shop.question, glow, 2, shop.discoA),
      ]);
    });

    test("a refused order shows a field for each ticket of each child that the buyer chose", async () => {
      const discos = await openDiscos();
      const [glow, paint] = await addTwoChildren(discos, discos.discoA);
      const shop = await withPupilName(discos, undefined, "quantity");

      const page = await bookAndRead(shop, [3, 0], {
        [`childQty${shop.discoA.id}_${glow!.id}`]: "2",
        [`childQty${shop.discoA.id}_${paint!.id}`]: "1",
      });

      expect(ticketFields(page)).toEqual([
        ...blankTickets(shop.question, shop.discoA, 3),
        ...blankTickets(shop.question, glow!, 2, shop.discoA),
        ...blankTickets(shop.question, paint!, 1, shop.discoA),
      ]);
    });

    test("in the browser, a raised count adds a field for each new ticket, and a lowered count removes the last ones", async () => {
      const shop = await ticketShop();
      const page = await createApp(inProcess).get(bothDiscos(shop));
      const window = dom.installDom(page.html);
      initQuestionVisibility();
      const count = requireElement<HTMLSelectElement>(
        window.document,
        `[name="quantity${shop.discoA.id}"]`,
      );
      const setCount = (value: string) => {
        // single-assignment-ignore: the test types into the form control
        count.value = value;
        fireEvent(count, new window.Event("change", { bubbles: true }));
        return requireElements<HTMLLabelElement>(
          window.document,
          ".custom-question[data-unit]",
        ).map((label) => {
          const input = requireElement<HTMLInputElement>(label, "input");
          return [
            label.textContent!.trim(),
            input.name,
            input.value,
            input.required,
          ];
        });
      };
      const field = (ticket: number, value = "") => [
        `Disco A, ticket ${ticket}`,
        fieldFor(shop.question, shop.discoA, { ticket }),
        value,
        true,
      ];

      const raised = setCount("3");
      // single-assignment-ignore: the test types into the form control
      requireElement<HTMLInputElement>(
        window.document,
        `[name="${fieldFor(shop.question, shop.discoA)}"]`,
      ).value = "Ava";
      const lowered = setCount("1");

      expect(raised).toEqual([field(1), field(2), field(3)]);
      expect(lowered).toEqual([field(1, "Ava")]);
    });
  },
);
