/** The warnings about one attendee. They show above the tabs of the attendee
 * page, on every tab, and the operator cannot dismiss them. A warning goes
 * away only when the booking no longer needs it. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { requireValue } from "#shared/required-value.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import {
  bookedThree,
  confirmDelete,
  deletePath,
  HIDDEN,
  hidden,
  type Shop,
  setQuantity,
  tabText,
  withBooking,
} from "#test/blackbox/answers/hidden.ts";
import {
  book,
  fieldFor,
  openDiscos,
  pupilNames,
  textOf,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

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

/** The style and the text of each flash message on a page. */
const flashesOf = (html: string): [string, string][] =>
  [
    ...html.matchAll(
      /<div [^>]*class="(\w+)" role="alert"[^>]*>([^<]*)<\/div>/g,
    ),
  ].map(([, style = "", text = ""]) => [style, text.trim()]);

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
    "Answers for each listing Pupil name (Disco A, item 1) Ava Pupil name (Disco A, item 2) Amy",
    "Abe",
  ],
  [
    "an answer that was hidden after the page opened",
    2,
    1,
    `${hidden(1)} Pupil name (Disco A, item 2) Amy Delete these answers`,
    "Abe",
  ],
];

describeWithEnv("the warnings about an attendee", { db: true }, () => {
  it("an answer for a ticket that the booking no longer takes shows in a warning on every tab", async () => {
    const shop = await bookedThree();

    await setQuantity(shop, 2);

    const warning = `Warning ${hidden(1)} Pupil name (Disco A, item 3) Abe Delete these answers`;
    expect(await tabText(shop)).toContain(warning);
    expect(await tabText(shop, "/edit")).toContain(warning);
    expect(await tabText(shop, "/actions")).toContain(warning);
  });

  it("the admin API lists only the answers of booked tickets", async () => {
    const shop = await bookedThree();

    await setQuantity(shop, 2);

    expect(await apiAnswers(shop)).toEqual([
      [0, "Ava"],
      [1, "Amy"],
    ]);
  });

  it("a listing answer on a line with no quantity is an answer for a ticket that is no longer booked", async () => {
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

  it("a read-only site shows the warning without the delete link", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 2);

    using _env = withEnv({ READ_ONLY_FROM: "2000-01-01" });
    const page = await shop.owner.get(`/admin/attendees/${shop.id}`);

    expect(textOf(page.html)).toContain(
      `Warning ${hidden(1)} Pupil name (Disco A, item 3) Abe`,
    );
    expect(page.html).not.toContain(deletePath(shop.id));
  });

  it("a manager who can edit the attendee deletes the hidden answers", async () => {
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

  it("a role below staff can neither open the delete page nor send it", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);
    const path = deletePath(shop.id);
    const confirmation = {
      answer_ids: await offeredIds(shop),
      confirmIdentifier: "PTA Parent",
      csrfToken: await ownerFormValue(shop, "csrfToken"),
    };
    const refused = "Ask the site owner for help.";

    // Each role asks in turn, after the role before it has its answers.
    const refusals = await (await rolesBelowStaff()).reduce(
      async (done, [role, visitor]) => {
        const before = await done;
        const opened = await visitor.get(path);
        const sent = await postConfirmation(visitor, path, confirmation);
        return [
          ...before,
          [
            role,
            opened.status,
            opened.html.includes(refused),
            sent.status,
            sent.body.includes(refused),
          ],
        ];
      },
      Promise.resolve<unknown[][]>([]),
    );

    expect(refusals).toEqual([
      ["editor", 403, true, 403, true],
      ["agent", 403, true, 403, true],
      ["scanner", 403, true, 403, true],
    ]);
    expect(await tabText(shop)).toContain(
      `${hidden(2)} Pupil name (Disco A, item 2) Amy Pupil name (Disco A, item 3) Abe`,
    );
    const manager = createApp(inProcess, await createTestManagerSession());
    const control = await postConfirmation(manager, path, confirmation);
    expect(control.status).toBe(302);
    expect(await tabText(shop)).not.toContain(HIDDEN);
  });

  it("the delete link brings the owner back to the tab where they clicked it", async () => {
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
    it(`a delete from a page opened earlier keeps ${name}`, async () => {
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

  it("a delete from a page opened earlier keeps a changed answer and its original", async () => {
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
      "Pupil name (Disco A, item 2) Bea Changed. At order: &quot;Amy&quot;.",
    );
    expect(page).not.toContain("Abe");
  });

  it("a delete whose answers are all booked again says nothing was deleted as an error and logs no delete", async () => {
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

  it("the delete page offers no form until the order has hidden answers", async () => {
    const shop = await bookedThree();
    const path = deletePath(shop.id);
    const visit = () => shop.owner.get(path);
    const { calls, result: page } = await measureWarmRequest(visit, visit);

    expect(calls).toBeLessThanOrEqual(2);
    expect(page.status).toBe(400);
    expect(textOf(page.html)).toContain(
      "This order has no answers for items that are no longer in the order.",
    );
    expect(page.html).not.toContain('name="answer_ids"');

    await setQuantity(shop, 1);
    const html = await checkAdminPage(shop.owner)(
      path,
      3,
      "Delete answers for items that are no longer in the order",
      'name="answer_ids"',
    );
    expect(textOf(html)).toContain(
      "Pupil name (Disco A, item 2) Amy Pupil name (Disco A, item 3) Abe",
    );
    expect(html).not.toContain("Pupil name (Disco A, item 1)");
  });

  it("a delete that names a wrong attendee name deletes nothing", async () => {
    const shop = await bookedThree();
    await setQuantity(shop, 1);

    await shop.owner.submit(deletePath(shop.id), {
      confirmIdentifier: "Someone else",
    });

    expect(await tabText(shop)).toContain(
      `${hidden(2)} Pupil name (Disco A, item 2) Amy Pupil name (Disco A, item 3) Abe`,
    );
  });

  it("a delete whose answer list is not a list of answers deletes nothing and says so", async () => {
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
});
