/**
 * Moving one named row: the arrow has to sit on that row's own markup. An
 * arrow posting the right address from some other row is one the person
 * looking at this row does not have, so it must not count.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { OpensAtOneRow } from "#test/specs/support/browser.ts";
import {
  type Direction,
  movingRowsOn,
  upArrowOn,
} from "#test/specs/support/reordering.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { recordingPage } from "#test-utils/test-browser/helpers.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { TestBrowser } from "#test-utils/test-browser.ts";

describe("finding a row's own arrow", () => {
  const LIST = "/admin/settings/statuses";
  const world = {} as TicketsWorld;
  type TableRows = Record<string, { id: number; row: string }>;

  /** A list open at the named row: the page holds every row given, and the
   * matched row is only ever the one carrying the name. */
  const listOpenAt =
    (rows: TableRows): OpensAtOneRow =>
    (_world, name) => {
      const browser = new TestBrowser();
      browser.currentHtml = `<table>${Object.values(rows)
        .map(({ id, row }) => `<tr data-id="${id}">${row}</tr>`)
        .join("")}</table>`;
      const found = rows[name]!;
      return Promise.resolve({
        browser,
        element: pageRoot(browser.page).querySelector<HTMLTableRowElement>(
          `tr[data-id="${found.id}"]`,
        )!,
        id: found.id,
        name,
        row: found.row,
        wayIn: `${LIST}/${found.id}`,
      });
    };

  const arrowAt = (id: number, direction: Direction = "up"): string =>
    `<td><form action="${LIST}/${id}/move-${direction === "up" ? "before" : "after"}" method="POST"><button>➤</button></form></td>`;

  /** The Confirmed row with an up arrow that posts under `list`. */
  const confirmedRowPostingUp = (list: string): string =>
    `<td>Confirmed</td><td><form action="${list}/7/move-before" method="POST"><button>➤</button></form></td>`;

  /** A list whose Confirmed row holds these cells beside its name, with any
   * other rows given alongside it. */
  const confirmedWith = (cells: string, others: TableRows = {}): TableRows => ({
    Confirmed: { id: 7, row: `<td>Confirmed</td>${cells}` },
    ...others,
  });

  /** The list already open at the Confirmed row, in front of this browser. */
  const confirmedOpenAt =
    (browser: TestBrowser, row: string, wayIn: string): OpensAtOneRow =>
    () =>
      Promise.resolve({
        browser,
        element: pageRoot(browser.page).querySelector("tr")!,
        id: 7,
        name: "Confirmed",
        row,
        wayIn,
      });

  /** Whether the list of these rows offers to move Confirmed one way. */
  const offersConfirmed = (
    rows: TableRows,
    direction: Direction = "up",
  ): Promise<boolean> =>
    movingRowsOn(LIST, listOpenAt(rows)).canMove(world, "Confirmed", direction);

  it("offers the arrow on the named row's own markup", async () => {
    expect(await offersConfirmed(confirmedWith(arrowAt(7)))).toBe(true);
  });

  it("does not offer an arrow rendered against somebody else's row", async () => {
    // The page carries this row's up-arrow address, but on the other row — the
    // person looking at Confirmed sees no arrow, so the story must not either.
    const rows = confirmedWith("<td></td>", {
      Paid: { id: 9, row: `<td>Paid</td>${arrowAt(7)}` },
    });
    expect(await offersConfirmed(rows)).toBe(false);
    await expect(
      movingRowsOn(LIST, listOpenAt(rows)).move(world, "Confirmed", "up"),
    ).rejects.toThrow('The list offers no way to move "Confirmed" up');
  });

  /** A page whose Confirmed row carries a up arrow that posts to
   * postsTo, served by a recording browser. Moving the row up sends that
   * form, so the send must be a POST to the arrow's own address. */
  const expectPressingUpSendsTo = async (
    postsTo: string,
    listPath: string | ((world: TicketsWorld) => string),
    mover: TicketsWorld,
  ): Promise<void> => {
    const row = `<td>Confirmed</td><td><form action="${postsTo}" method="POST"><button name="status" value="confirmed">➤</button></form></td>`;
    const { browser, sent } = recordingPage(
      `<form action="${postsTo}" method="POST"><button name="status" value="other">➤</button></form><table><tr>${row}</tr></table>`,
    );
    const arrows = movingRowsOn(
      listPath,
      confirmedOpenAt(browser, row, `${LIST}/7`),
    );

    await arrows.move(mover, "Confirmed", "up");

    expect(sent().method).toBe("POST");
    expect(sent().path).toBe(postsTo);
    expect(sent().body).toBe("status=confirmed");
  };

  it("presses the row's own arrow, sending its form where it posts", async () => {
    await expectPressingUpSendsTo(`${LIST}/7/move-before`, LIST, world);
  });

  it("reads a list path the world carries", async () => {
    const path = `${LIST}/7/answers`;
    await expectPressingUpSendsTo(
      `${path}/7/move-before`,
      (w: TicketsWorld) => `${LIST}/${w.listingId}/answers`,
      { listingId: 7 } as TicketsWorld,
    );
  });

  it("does not read the other direction's arrow as this one's", async () => {
    const rows = confirmedWith(arrowAt(7, "down"));
    expect(await offersConfirmed(rows, "up")).toBe(false);
    expect(await offersConfirmed(rows, "down")).toBe(true);
  });

  it("the up arrow moves the named row up", async () => {
    const row = confirmedRowPostingUp(LIST);
    const { browser, sent } = recordingPage(`<table><tr>${row}</table>`);
    const arrow = upArrowOn(LIST, confirmedOpenAt(browser, row, `${LIST}/7`));

    await arrow.movesUp(world, "Confirmed");

    expect(sent().path).toBe(`${LIST}/7/move-before`);
  });

  it("the up arrow asks about the move up, not the move down", async () => {
    expect(
      await upArrowOn(LIST, listOpenAt(confirmedWith(arrowAt(7)))).offersMoveUp(
        world,
        "Confirmed",
      ),
    ).toBe(true);
    expect(
      await upArrowOn(
        LIST,
        listOpenAt(confirmedWith(arrowAt(7, "down"))),
      ).offersMoveUp(world, "Confirmed"),
    ).toBe(false);
  });

  it("names the list from the world when the caller hands a function", async () => {
    const list = "/admin/questions/3/answers";
    const row = confirmedRowPostingUp(list);
    const { browser, sent } = recordingPage(`<table><tr>${row}</table>`);
    const asked = {
      buyerQuestion: { id: 3, text: "Collection day?" },
    } as TicketsWorld;
    const arrows = movingRowsOn(
      (w) => `/admin/questions/${w.buyerQuestion!.id}/answers`,
      confirmedOpenAt(browser, row, `${list}/7`),
    );

    await arrows.move(asked, "Confirmed", "up");

    expect(sent().path).toBe(`${list}/7/move-before`);
  });
});
