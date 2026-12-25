/** The booking page fields of a question that asks once for each ticket. The
 * page sends a field only for each ticket that a line takes when it opens,
 * and the page script adds or removes a field when the buyer changes a
 * count. */

import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import { initQuestionVisibility } from "#src/ui/client/admin/custom-question-visibility.ts";
import {
  addPartyPack,
  addQuestion,
  bookAndRead,
  type Discos,
  fieldFor,
  openDiscos,
  type PupilShop,
  ticketNames,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";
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

/** Free children under `parent`, each with its name and the most tickets
 * that it takes in one order. */
const addChildren = async (
  shop: Discos,
  parent: SeededListing,
  shapes: readonly [string, number][],
): Promise<SeededListing[]> => {
  // Add the children one at a time, so their ids follow the given order.
  const children = await shapes.reduce(
    async (added: Promise<SeededListing[]>, [name, most]) => [
      ...(await added),
      await addFreeListing(shop, name, most),
    ],
    Promise.resolve([]),
  );
  await shop.api.put(`/api/admin/listings/${parent.id}`, {
    child_listing_ids: children.map(({ id }) => id),
  });
  return children;
};

/** The count that the quantity control of `listing` opens with, and the most
 * that it offers. */
const quantityControl = (html: string, listing: SeededListing): number[] => {
  const options = html
    .split(`<select name="quantity${listing.id}">`)[1]!
    .split("</select>")[0]!;
  return [
    /<option value="(\d+)" selected>/,
    /<option value="(\d+)"[^>]*>\d+<\/option>$/,
  ].map((pattern) => Number(options.match(pattern)![1]));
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

    it("a page that opens with one ticket of a line capped at 100 sends one field for that line", async () => {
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

    it("a page that opens with no tickets sends no field", async () => {
      const shop = await ticketShop();

      const page = await createApp(inProcess).get(bothDiscos(shop));

      expect(ticketFields(page.html)).toEqual([]);
    });

    it("a page that hides the count sends the field of its one ticket", async () => {
      const { listing: single, question } = await soloTicketDisco(
        "Solo Disco",
        1,
      );

      const page = await createApp(inProcess).get(`/ticket/${single.slug}`);

      expect(ticketFields(page.html)).toEqual(
        blankTickets(question, single, 1),
      );
    });

    for (const [count, available] of [
      [6, 5],
      [3, 3],
    ] as const) {
      it(`keeps the answers for ${available} available tickets on a refused order of ${count}`, async () => {
        const shop = await ticketShop();
        const page = await bookAndRead(
          shop,
          [count, 0],
          ticketNames(shop, ["Ava", "Amy"]),
        );
        expect(page.includes("Choose another quantity.")).toBe(
          count > available,
        );
        expect(ticketFields(page)).toEqual([
          [fieldFor(shop.question, shop.discoA, { ticket: 1 }), "Ava"],
          [fieldFor(shop.question, shop.discoA, { ticket: 2 }), "Amy"],
          ...blankTickets(shop.question, shop.discoA, available).slice(2),
        ]);
      });
    }

    const openPackPage = async () => {
      const shop = await ticketShop();
      const pack = await addPartyPack(shop, [shop.discoA], { quantity: 2 });
      const page = await createApp(inProcess).get(`/ticket/${pack.slug}`);
      return { pack, page, shop };
    };

    it("a package page opens with a field for each ticket of its first pack", async () => {
      const { pack, page, shop } = await openPackPage();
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

    /** The test name, the most tickets of the sole child, the pre-filled
     * count of its parent, and the count and the most that the parent's
     * control opens with. */
    const SOLE_CHILD_PAGES: [string, number, number, number[]][] = [
      [
        "a sole child opens with a field for each ticket of its parent",
        5,
        2,
        [2, 5],
      ],
      [
        "a pre-filled count above what a sole child can serve opens with the count and the fields that the child allows",
        2,
        4,
        [2, 2],
      ],
    ];

    for (const [name, most, prefilled, control] of SOLE_CHILD_PAGES) {
      it(name, async () => {
        const discos = await openDiscos();
        const [glow] = await addChildren(discos, discos.discoA, [
          ["Glow Pack", most],
        ]);
        const shop = await withPupilName(discos, undefined, "quantity");

        const page = await createApp(inProcess).get(
          `${bothDiscos(shop)}?q_${shop.discoA.id}=${prefilled}`,
        );

        expect(quantityControl(page.html, shop.discoA)).toEqual(control);
        expect(ticketFields(page.html)).toEqual([
          ...blankTickets(shop.question, shop.discoA, control[0]!),
          ...blankTickets(shop.question, glow!, control[0]!, shop.discoA),
        ]);
      });
    }

    it("a refused order shows a field for each ticket of each child that the buyer chose", async () => {
      const discos = await openDiscos();
      const [glow, paint] = await addChildren(discos, discos.discoA, [
        ["Glow Pack", 5],
        ["Face Paint", 5],
      ]);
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

    const readTicketFields = (doc: Parameters<typeof requireElements>[0]) =>
      requireElements<HTMLLabelElement>(doc, ".custom-question[data-unit]").map(
        (label) => {
          const input = requireElement<HTMLInputElement>(label, "input");
          return [
            label.textContent!.trim(),
            input.name,
            input.value,
            label.hidden,
            input.disabled,
            input.required,
          ];
        },
      );

    const changeSelect = (
      win: ReturnType<typeof dom.installDom>,
      selector: string,
      value: string,
    ) => {
      const control = requireElement<HTMLSelectElement>(win.document, selector);
      // single-assignment-ignore: the test types into the form control
      control.value = value;
      fireEvent(control, new win.Event("change", { bubbles: true }));
      return readTicketFields(win.document);
    };

    const openBrowserPage = async (url: string) => {
      const page = await createApp(inProcess).get(url);
      const win = dom.installDom(page.html);
      initQuestionVisibility();
      return win;
    };

    it("in the browser, a raised count adds a field for each new ticket, a lowered count hides and disables the last ones, and a raised count shows them again with their answers", async () => {
      const shop = await ticketShop();
      const window = await openBrowserPage(bothDiscos(shop));
      const setCount = (value: string) =>
        changeSelect(window, `[name="quantity${shop.discoA.id}"]`, value);
      const typeAnswer = (ticket: number, value: string) => {
        // single-assignment-ignore: the test types into the form control
        requireElement<HTMLInputElement>(
          window.document,
          `[name="${fieldFor(shop.question, shop.discoA, { ticket })}"]`,
        ).value = value;
      };
      const field = (ticket: number, value: string, taken: boolean) => [
        `Disco A, item ${ticket}`,
        fieldFor(shop.question, shop.discoA, { ticket }),
        value,
        !taken,
        !taken,
        taken,
      ];

      const raised = setCount("3");
      typeAnswer(1, "Ava");
      typeAnswer(3, "Cal");
      const lowered = setCount("1");
      const raisedAgain = setCount("3");

      expect(raised).toEqual([
        field(1, "", true),
        field(2, "", true),
        field(3, "", true),
      ]);
      expect(lowered).toEqual([
        field(1, "Ava", true),
        field(2, "", false),
        field(3, "Cal", false),
      ]);
      expect(raisedAgain).toEqual([
        field(1, "Ava", true),
        field(2, "", true),
        field(3, "Cal", true),
      ]);
    });

    const visibleLabels = (rows: ReturnType<typeof readTicketFields>) =>
      rows.map(([label, name, , hidden]) => [label, name, hidden]);

    const hiddenPairs = (rows: ReturnType<typeof readTicketFields>) =>
      rows.map(([, , , hidden, disabled]) => [hidden, disabled]);

    it("in the browser, raising a package count multiplies template ticket fields by its fixed quantity", async () => {
      const { pack, page, shop } = await openPackPage();
      const window = dom.installDom(page.html);
      initQuestionVisibility();
      const setPacks = (value: string) =>
        changeSelect(window, `[name="packageQuantity${pack.id}"]`, value);
      expect(visibleLabels(setPacks("2"))).toEqual(
        [1, 2, 3, 4].map((ticket) => [
          `Disco A in Party Pack, item ${ticket}`,
          fieldFor(shop.question, shop.discoA, { packageId: pack.id, ticket }),
          false,
        ]),
      );
      expect(hiddenPairs(setPacks("1"))).toEqual([
        [false, false],
        [false, false],
        [true, true],
        [true, true],
      ]);
    });

    it("in the browser, a sole child mirrors its parent count as ticket fields are cloned and hidden", async () => {
      const discos = await openDiscos();
      const [glow] = await addChildren(discos, discos.discoA, [
        ["Glow Pack", 5],
      ]);
      const shop = await withPupilName(discos, glow, "quantity");
      const window = await openBrowserPage(bothDiscos(shop));
      const setParent = (value: string) =>
        changeSelect(window, `[name="quantity${shop.discoA.id}"]`, value);

      expect(visibleLabels(setParent("2"))).toEqual(
        [1, 2].map((ticket) => [
          `Glow Pack with Disco A, item ${ticket}`,
          fieldFor(shop.question, glow!, { parent: shop.discoA, ticket }),
          false,
        ]),
      );
      expect(hiddenPairs(setParent("0"))).toEqual([
        [true, true],
        [true, true],
      ]);
    });
  },
);
