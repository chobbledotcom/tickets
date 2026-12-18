/**
 * Moving one row up or down a list the site puts in an order.
 *
 * Every row on such a list renders the same arrow, so a story finds its own
 * row's arrow by the address that arrow's form posts to — pressing the first
 * one on the page would move somebody else's row. The arrow has to sit on the
 * named row's own markup: one posting the right address from some other row
 * is an arrow the person looking at this row does not have. The form itself
 * is then submitted from the page in front of the person, so an arrow that is
 * switched off, or whose form the page stopped rendering, fails the story
 * instead of being reached around. A row the list offers no arrow for is one
 * that can go no further, which is how the site says "nowhere left to go" —
 * so a story asks whether the arrow is there, and pressing one that is not
 * fails.
 */

import { requireValue } from "#shared/required-value.ts";
import type { OpensAtOneRow } from "#test/specs/support/browser.ts";
import type {
  ActOnOneThing,
  AsksAboutOneThing,
  TicketsWorld,
} from "#test/specs/support/world.ts";
import {
  type SelectedForm,
  wayToPost,
} from "#test-utils/test-browser/pressing.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

export type Direction = "up" | "down";

/** The move route each arrow posts to: up goes before the row above, and
 * down goes after the row below. */
const MOVE_TAIL: Record<Direction, string> = {
  down: "move-after",
  up: "move-before",
};

/** The address one world sees a list at: fixed, or worked out from the world
 * when the address carries its state. */
type ListPath = string | ((world: TicketsWorld) => string);

/** Moving one named row around a list. */
/** Whether the list offers to move one named row one way. */
type AsksAboutAMove = (
  world: TicketsWorld,
  name: string,
  direction: Direction,
) => Promise<boolean>;

export interface MovesNamedRows {
  /** Whether the list offers to move this row that way at all. */
  canMove: AsksAboutAMove;
  /** Press this row's own arrow. A row the list offers no arrow for is one
   * nobody could move, so this fails rather than quietly doing nothing. */
  move(world: TicketsWorld, name: string, direction: Direction): Promise<void>;
}

/** The address one world sees the list at. The caller names the list
 * directly, or hands a function when the address carries the world's state.
 * This function stays flat at module level with a block body, because the
 * coverage merge mis-sums a nested arrow's body lines across isolates. */
const listPathOn = (listPath: ListPath, world: TicketsWorld): string => {
  if (typeof listPath === "function") {
    return listPath(world);
  }
  return listPath;
};

export const movingRowsOn = (
  listPath: ListPath,
  openAt: OpensAtOneRow,
): MovesNamedRows => {
  /** The list in front of somebody, and where this row's arrow for going that
   * way posts — or nothing when the row offers them no such arrow. Read off
   * the named row's own markup, so an arrow rendered beside somebody else's
   * row is never taken for this one's. */
  const arrowFor = async (
    world: TicketsWorld,
    name: string,
    direction: Direction,
  ): Promise<{ browser: TestBrowser; selected: SelectedForm | null }> => {
    const { browser, element, id } = await openAt(world, name);
    const posts = `${listPathOn(listPath, world)}/${id}/${MOVE_TAIL[direction]}`;
    return {
      browser,
      selected: wayToPost(element, posts),
    };
  };
  return {
    canMove: async (world, name, direction) =>
      (await arrowFor(world, name, direction)).selected !== null,
    move: async (world, name, direction) => {
      const { browser, selected } = await arrowFor(world, name, direction);
      await browser.sendSelectedForm(
        requireValue(
          selected,
          `The list offers no way to move "${name}" ${direction}`,
        ),
        {},
      );
    },
  };
};

/** The up arrow on one row of a list: press it, or ask if the row has it. A
 * row at the top has no up arrow. */
export interface UpArrow {
  movesUp: ActOnOneThing;
  offersMoveUp: AsksAboutOneThing;
}

/** The up arrow on each named row of the list at `listPath`. */
export const upArrowOn = (
  listPath: ListPath,
  openAt: OpensAtOneRow,
): UpArrow => {
  const arrows = movingRowsOn(listPath, openAt);
  return {
    movesUp: (world, name) => arrows.move(world, name, "up"),
    offersMoveUp: (world, name) => arrows.canMove(world, name, "up"),
  };
};
