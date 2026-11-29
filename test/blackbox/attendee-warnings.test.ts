/** The warnings about one attendee. They show above the tabs of the attendee
 * page, on every tab, and the operator cannot dismiss them. A warning goes
 * away only when the booking no longer needs it. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import { requireValue } from "#shared/required-value.ts";
import {
  addGlowPack,
  attendeeIds,
  book,
  type Discos,
  fieldFor,
  openDiscos,
  pupilNames,
  textOf,
  ticketNames,
  withPupilName,
} from "#test/blackbox/discos.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createPaidTestAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

/** The words of the warning about hidden answers. */
const hidden = (count: number) =>
  `${count === 1 ? "1 answer is for a ticket that is" : `${count} answers are for tickets that are`} no longer booked. Raise the quantity to show them again, or delete them.`;

/** Words that any warning about hidden answers holds. */
const HIDDEN = "no longer booked. Raise the quantity";

type Shop = Discos & { readonly question: number };

/** The booking of a shop's only parent on disco A. */
const withBooking = async (shop: Shop): Promise<Shop & { id: number }> => {
  const [id] = await attendeeIds(shop.api, shop.discoA);
  return { ...shop, id: requireValue(id, "Disco A has no booking") };
};

/** A parent books three places on disco A, and types a name for each. */
const bookedThree = async (): Promise<Shop & { id: number }> => {
  const shop = await withPupilName(await openDiscos(), undefined, "quantity");
  await book(shop, [3, 0], ticketNames(shop, ["Ava", "Amy", "Abe"]));
  return withBooking(shop);
};

const QUESTION_BOOKINGS = v.object({
  bookings: v.array(
    v.object({ free_text: v.string(), line: v.object({ ticket: v.number() }) }),
  ),
});

/** Each answer that the admin API lists for the shop's question, as its
 * ticket and its text. */
const apiAnswers = async (shop: Shop) =>
  v
    .parse(
      QUESTION_BOOKINGS,
      (await shop.api.get(`/api/admin/questions/${shop.question}/bookings`))
        .body,
    )
    .bookings.map(({ free_text, line }) => [line.ticket, free_text]);

/** The owner sets the quantity of the booking's only line. */
const setQuantity = (shop: Shop & { id: number }, quantity: number) =>
  shop.owner.submit(
    `/admin/attendees/${shop.id}/edit`,
    { qty0: String(quantity) },
    `/admin/attendees/${shop.id}`,
  );

/** The style and the text of each flash message on a page. */
const flashesOf = (html: string): [string, string][] =>
  [
    ...html.matchAll(
      /<div [^>]*class="(\w+)" role="alert"[^>]*>([^<]*)<\/div>/g,
    ),
  ].map(([, style = "", text = ""]) => [style, text.trim()]);

/** The text of one tab of the attendee page. */
const tabText = async (shop: Shop & { id: number }, tab = "") =>
  textOf((await shop.owner.get(`/admin/attendees/${shop.id}${tab}`)).html);

const deletePath = (id: number) =>
  `/admin/attendees/${id}/delete-hidden-answers`;

/** The value of one hidden field of the owner's delete page. */
const ownerFormValue = async (
  shop: Shop & { id: number },
  name: string,
): Promise<string> => {
  const page = await shop.owner.get(deletePath(shop.id));
  return requireValue(
    page.html.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`))?.[1],
    `The delete page has no ${name} field`,
  );
};

/** The answers that the delete page offers to delete. */
const offeredIds = (shop: Shop & { id: number }): Promise<string> =>
  ownerFormValue(shop, "answer_ids");

/** The owner confirms the delete page. `answerIds` replaces the answers that
 * the page offers, as a page opened earlier sends them. */
const confirmDelete = (shop: Shop & { id: number }, answerIds?: string) =>
  shop.owner.submit(deletePath(shop.id), {
    confirmIdentifier: "PTA Parent",
    ...(answerIds === undefined ? {} : { answer_ids: answerIds }),
  });

/** Each role below staff, as a visitor with its session. */
const rolesBelowStaff = async (): Promise<[string, App][]> => [
  ["editor", createApp(inProcess, (await createTestEditorSession()).cookie)],
  ["agent", createApp(inProcess, (await createTestAgentSession()).cookie)],
  ["scanner", createApp(inProcess, (await createTestScannerSession()).cookie)],
];

/** The visitor posts the fields of a valid confirmation, as the form sends
 * them. The visitor cannot open the page, so the fields come from the
 * owner's copy of it. */
const postConfirmation = async (
  visitor: App,
  path: string,
  fields: Record<string, string>,
): Promise<{ body: string; status: number }> => {
  const response = await visitor.target(
    new Request(`http://localhost${path}`, {
      body: new URLSearchParams(fields).toString(),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: visitor.cookieHeader(),
        host: "localhost",
      },
      method: "POST",
    }),
  );
  return { body: await response.text(), status: response.status };
};

/** A delete page opened at one quantity, and sent after the owner sets
 * another: what the attendee page still shows, and what is gone. */
const STALE_DELETES: [string, number, number, string, string][] = [
  [
    "an answer that is booked again",
    1,
    2,
    "Answers for each listing Pupil name (Disco A, ticket 1) Ava Pupil name (Disco A, ticket 2) Amy",
    "Abe",
  ],
  [
    "an answer that was hidden after the page opened",
    2,
    1,
    `${hidden(1)} Pupil name (Disco A, ticket 2) Amy Delete these answers`,
    "Abe",
  ],
];

/** The lists of attendees that sum up their warnings, and their paths. */
const LIST_PAGES: [string, (shop: Shop) => string, string][] = [
  [
    "the attendees page",
    () => "/admin/attendees",
    "1 attendee on this page has warnings about their whole booking",
  ],
  [
    "a listing's attendees tab",
    (shop) => `/admin/listing/${shop.discoA.id}/attendees`,
    "1 attendee has warnings about their whole booking",
  ],
];

/** The summary words on a listing's attendees tab. */
const ROSTER_SUMMARY = "attendee has warnings about their whole booking";

/** The text of a listing's attendees tab, with the query `query`. */
const rosterText = async (
  { owner }: Discos,
  listing: { id: number },
  query = "",
) =>
  textOf(
    (await owner.get(`/admin/listing/${listing.id}/attendees${query}`)).html,
  );

/** The warning about a listing booked without its Glow Pack. */
const withoutGlowPack = (parent: string) =>
  `${parent} needs one of its child listings booked too (Glow Pack). Add one on the attendee's Edit tab.`;

describeWithEnv("the warnings about an attendee", { db: true }, () => {
  test("an answer for a ticket that the booking no longer takes shows in a warning on every tab", async () => {
    const shop = await bookedThree();

    await setQuantity(shop, 2);

    const warning = `Warning ${hidden(1)} Pupil name (Disco A, ticket 3) Abe Delete these answers`;
    expect(await tabText(shop)).toContain(warning);
    expect(await tabText(shop, "/edit")).toContain(warning);
    expect(await tabText(shop, "/actions")).toContain(warning);
  });

  test("the answers table shows only the answers of booked tickets", async () => {
    const shop = await bookedThree();

    await setQuantity(shop, 1);

    const page = await tabText(shop);
    expect(page).toContain(
      "Answers for each listing Pupil name (Disco A, ticket 1) Ava",
    );
    expect(page.split("Answers for each listing")[1]).not.toContain("Amy");
  });

  test("the admin API lists only the answers of booked tickets", async () => {
    const shop = await bookedThree();

    await setQuantity(shop, 2);

    expect(await apiAnswers(shop)).toEqual([
      [0, "Ava"],
      [1, "Amy"],
    ]);
  });

  test("a listing answer on a line with no quantity is an answer for a ticket that is no longer booked", async () => {
    const shop = await withPupilName(await openDiscos());
    await book(shop, [1, 0], pupilNames(shop, "Ava", null));
    const booked = await withBooking(shop);

    await shop.owner.submit(
      `/admin/attendees/${booked.id}/edit`,
      { noqty0: "1", qty0: "0" },
      `/admin/attendees/${booked.id}`,
    );

    expect(await tabText(booked)).toContain(
      `Warning ${hidden(1)} Pupil name (Disco A) Ava Delete these answers`,
    );
    expect(await apiAnswers(shop)).toEqual([]);
  });

  test("a read-only site shows the warning without the delete link", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 2);

    using _env = withEnv({ READ_ONLY_FROM: "2000-01-01" });
    const page = await shop.owner.get(`/admin/attendees/${shop.id}`);

    expect(textOf(page.html)).toContain(
      `Warning ${hidden(1)} Pupil name (Disco A, ticket 3) Abe`,
    );
    expect(page.html).not.toContain(deletePath(shop.id));
  });

  test("a booking whose answers are all booked shows no warning", async () => {
    const shop = await bookedThree();

    expect(await tabText(shop)).not.toContain(HIDDEN);
  });

  test("raising the quantity again shows the answers and clears the warning", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);

    await setQuantity(shop, 3);

    const page = await tabText(shop);
    expect(page).not.toContain(HIDDEN);
    expect(page).toContain(
      "Pupil name (Disco A, ticket 2) Amy Pupil name (Disco A, ticket 3) Abe",
    );
  });

  test("the owner deletes the hidden answers, and raising the quantity shows no answer for those tickets", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);

    const sent = await confirmDelete(shop);
    await setQuantity(shop, 3);

    expect([sent.status, sent.location?.split("?")[0]]).toEqual([
      302,
      `/admin/attendees/${shop.id}`,
    ]);
    const page = await tabText(shop);
    expect(page).not.toContain(HIDDEN);
    expect(page).not.toContain("Amy");
    expect(page).not.toContain("Abe");
  });

  test("a manager who can edit the attendee deletes the hidden answers", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);
    const manager = createApp(inProcess, await createTestManagerSession());

    const sent = await manager.submit(deletePath(shop.id), {
      confirmIdentifier: "PTA Parent",
    });
    await setQuantity(shop, 3);

    expect([sent.status, sent.location?.split("?")[0]]).toEqual([
      302,
      `/admin/attendees/${shop.id}`,
    ]);
    const page = await tabText(shop);
    expect(page).not.toContain(HIDDEN);
    expect(page).not.toContain("Amy");
    expect(page).not.toContain("Abe");
  });

  test("a role below staff can neither open the delete page nor send it", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);
    const path = deletePath(shop.id);
    const confirmation = {
      answer_ids: await offeredIds(shop),
      confirmIdentifier: "PTA Parent",
      csrfToken: await ownerFormValue(shop, "csrfToken"),
    };
    const refused = "Ask the site owner for help.";

    const refusals = [];
    for (const [role, visitor] of await rolesBelowStaff()) {
      const opened = await visitor.get(path);
      const sent = await postConfirmation(visitor, path, confirmation);
      refusals.push([
        role,
        opened.status,
        opened.html.includes(refused),
        sent.status,
        sent.body.includes(refused),
      ]);
    }

    expect(refusals).toEqual([
      ["editor", 403, true, 403, true],
      ["agent", 403, true, 403, true],
      ["scanner", 403, true, 403, true],
    ]);
    expect(await tabText(shop)).toContain(
      `${hidden(2)} Pupil name (Disco A, ticket 2) Amy Pupil name (Disco A, ticket 3) Abe`,
    );
    const manager = createApp(inProcess, await createTestManagerSession());
    const control = await postConfirmation(manager, path, confirmation);
    expect(control.status).toBe(302);
    expect(await tabText(shop)).not.toContain(HIDDEN);
  });

  test("the delete link brings the owner back to the tab where they clicked it", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);
    const editTab = `/admin/attendees/${shop.id}/edit`;

    const link = requireValue(
      (await shop.owner.get(editTab)).html.match(
        /href="([^"]*delete-hidden-answers[^"]*)"/,
      )?.[1],
      "The edit tab has no delete link",
    );
    const sent = await shop.owner.submit(
      link,
      { confirmIdentifier: "PTA Parent" },
      deletePath(shop.id),
    );

    expect(link).toBe(
      `${deletePath(shop.id)}?return_url=${encodeURIComponent(editTab)}`,
    );
    expect([sent.status, sent.location?.split("?")[0]]).toEqual([302, editTab]);
    expect(await tabText(shop)).not.toContain(HIDDEN);
  });

  for (const [name, opened, then, kept, gone] of STALE_DELETES) {
    test(`a delete from a page opened earlier keeps ${name}`, async () => {
      const shop = await bookedThree();
      await setQuantity(shop, opened);
      const answerIds = await offeredIds(shop);

      await setQuantity(shop, then);
      await confirmDelete(shop, answerIds);

      const page = await tabText(shop);
      expect(page).toContain(kept);
      expect(page).not.toContain(gone);
    });
  }

  test("a delete from a page opened earlier keeps a changed answer and its original", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);
    const answerIds = await offeredIds(shop);

    const otherAdmin = createApp(shop.owner.target);
    await otherAdmin.logIn();
    const otherShop = { ...shop, owner: otherAdmin };
    await setQuantity(otherShop, 2);
    const field = `${fieldFor(shop.question, shop.discoA, { ticket: 2 })}_at`;
    const attendeePath = `/admin/attendees/${shop.id}`;
    const saved = await otherAdmin.submit(
      `${attendeePath}/edit`,
      { [field]: "Bea" },
      attendeePath,
    );
    expect(saved.status).toBe(302);
    await setQuantity(otherShop, 1);

    await confirmDelete(shop, answerIds);

    const page = await tabText(shop);
    expect(page).toContain(hidden(1));
    expect(page).toContain(
      "Pupil name (Disco A, ticket 2) Bea Changed. At booking: &quot;Amy&quot;.",
    );
    expect(page).not.toContain("Abe");
  });

  test("a delete whose answers are all booked again says nothing was deleted as an error and logs no delete", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);
    const [bookedAgain] = (await offeredIds(shop)).split(",");
    await setQuantity(shop, 2);

    const sent = await confirmDelete(shop, bookedAgain);
    const page = await shop.owner.get(
      requireValue(sent.location, "The delete sent the owner nowhere"),
    );
    const log = await shop.owner.get("/admin/log");

    expect(flashesOf(page.html)).toEqual([
      [
        "error",
        "Nothing was deleted. Open the page again to check the answers.",
      ],
    ]);
    expect(textOf(log.html)).not.toContain(
      "answers for tickets that are no longer booked deleted",
    );
  });

  test("the delete page of a booking with no answers for tickets that are no longer booked says so and offers no form", async () => {
    const shop = await bookedThree();

    const page = await shop.owner.get(deletePath(shop.id));

    expect(page.status).toBe(400);
    expect(textOf(page.html)).toContain(
      "This booking has no answers for tickets that are no longer booked.",
    );
    expect(page.html).not.toContain('name="answer_ids"');
  });

  test("a delete that names a wrong attendee name deletes nothing", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);

    await shop.owner.submit(deletePath(shop.id), {
      confirmIdentifier: "Someone else",
    });

    expect(await tabText(shop)).toContain(
      `${hidden(2)} Pupil name (Disco A, ticket 2) Amy Pupil name (Disco A, ticket 3) Abe`,
    );
  });

  test("a delete whose answer list is not a list of answers deletes nothing and says so", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);

    const sent = await confirmDelete(shop, "2:x");
    const page = await shop.owner.get(
      requireValue(sent.location, "The delete sent the owner nowhere"),
    );

    expect(textOf(page.html)).toContain(
      "The answers to delete are not valid. Open the page again.",
    );
    expect(await tabText(shop)).toContain(hidden(2));
  });

  for (const [list, path, summary] of LIST_PAGES) {
    test(`${list} names each attendee with warnings, and what is wrong`, async () => {
      const shop = await bookedThree();
      await setQuantity(shop, 2);

      const page = textOf((await shop.owner.get(path(shop))).html);

      expect(page).toContain(`${summary} PTA Parent ${hidden(1)}`);
    });

    test(`${list} shows no warnings summary when no attendee has one`, async () => {
      const shop = await bookedThree();

      const page = textOf((await shop.owner.get(path(shop))).html);

      expect(page).not.toContain("has warnings");
    });
  }

  test("the listing warning summary names an attendee whatever the check-in choice shows", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 2);

    const checkedIn = await rosterText(shop, shop.discoA, "?filter=in");

    expect(checkedIn).toContain(`1 ${ROSTER_SUMMARY} PTA Parent ${hidden(1)}`);
  });

  test("a listing's warning summary names a warning about another listing in the booking", async () => {
    const shop = await openDiscos();
    await book(shop, [1, 1], {});

    await addGlowPack(shop, [shop.discoA]);

    expect(await rosterText(shop, shop.discoB)).toContain(
      `1 ${ROSTER_SUMMARY} PTA Parent ${withoutGlowPack("Disco A")}`,
    );
  });

  test("a listing's warning summary names only the attendees of the chosen date", async () => {
    const shop = await openDiscos();
    const fair = await addListing(shop.api, {
      listing_type: "daily",
      max_attendees: 10,
      name: "Daily Fair",
    });
    for (const [date, name] of [
      ["2027-01-02", "Day One Buyer"],
      ["2027-01-04", "Day Two Buyer"],
    ]) {
      await shop.api.post("/api/admin/attendees", {
        lines: [{ date, listingId: fair.id, quantity: 1 }],
        name,
      });
    }
    await addGlowPack(shop, [fair]);

    const firstDay = await rosterText(shop, fair, "?date=2027-01-02");

    expect(firstDay).toContain(
      `1 ${ROSTER_SUMMARY} Day One Buyer ${withoutGlowPack("Daily Fair")}`,
    );
    expect(firstDay).not.toContain("Day Two Buyer");
  });

  test("a listing's warning summary names an attendee under Failed Payments", async () => {
    const shop = await openDiscos();
    const paid = await addListing(shop.api, {
      max_attendees: 10,
      name: "Paid Disco",
      unit_price: 300,
    });
    await createPaidTestAttendee(paid.id, "Unpaid", "u@example.com", "", 300);

    await addGlowPack(shop, [paid]);

    const page = await rosterText(shop, paid);
    expect(page).toContain("Failed Payments");
    expect(page).toContain(
      `1 ${ROSTER_SUMMARY} Unpaid ${withoutGlowPack("Paid Disco")}`,
    );
  });
});
