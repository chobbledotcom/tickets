/**
 * The small shared lookups every story leans on. A story that carried on with a
 * missing record would report the wrong thing — "it forwards nowhere" reads the
 * same as "the listing was destroyed" — so each of these fails loudly instead,
 * and that is what is checked here.
 */

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { getEnv } from "#shared/env.ts";
import { namedThings, putsThingsBack } from "#test/specs/support/memory.ts";
import {
  asksIfThereIs,
  keepsAnswerAs,
  keepWhatTheyWereTold,
  scenarioEnv,
  step,
  stillThere,
  type TicketsWorld,
  theBooking,
  theListing,
  whatTheyWereTold,
  whatWasKeptFor,
  worldWith,
} from "#test/specs/support/world.ts";

/** A World that can remember things by name, for the lookups that read them
 * back. */
const worldRemembering = (): TicketsWorld =>
  worldWith({ things: namedThings() });

describe("the story's shared lookups", () => {
  test("gives back the listing the story is working on", () => {
    expect(theListing(worldWith({ listingId: 7 }))).toBe(7);
  });

  test("fails loudly when no listing was set up", () => {
    expect(() => theListing(worldWith({}))).toThrow("the listing");
  });

  test("gives back the booking the story is working on", () => {
    expect(theBooking(worldWith({ attendeeId: 12 }))).toBe(12);
  });

  test("fails loudly when no booking was set up", () => {
    expect(() => theBooking(worldWith({}))).toThrow("the booking");
  });

  describe("changing the environment for one scenario", () => {
    test("changes it, and puts it back when the scenario ends", async () => {
      // The real put-things-back, so this proves the undo is registered in a
      // shape it will actually accept at the end of a scenario.
      const cleanup = putsThingsBack();
      const world = worldWith({ cleanup });

      scenarioEnv(world, { TICKETS_WORLD_TEST: "on" });
      expect(getEnv("TICKETS_WORLD_TEST")).toBe("on");

      await cleanup.runAll();
      expect(getEnv("TICKETS_WORLD_TEST")).toBe(undefined);
    });
  });

  describe("what the story kept for somebody", () => {
    test("hands each person back their own answer, not the other's", () => {
      const world = worldRemembering();
      keepWhatTheyWereTold(world, "the organiser", "Status created");
      keepWhatTheyWereTold(world, "the editor", "You cannot do that");
      expect(whatTheyWereTold(world, "the organiser")).toBe("Status created");
      expect(whatTheyWereTold(world, "the editor")).toBe("You cannot do that");
    });

    test("fails loudly when the story kept nothing for them", () => {
      expect(() =>
        whatTheyWereTold(worldRemembering(), "the organiser"),
      ).toThrow('the told "the organiser"');
    });

    test("reads a different kind of thing under the same name", () => {
      const world = worldRemembering();
      world.things.remember("ticket", "Ada", "abc123");
      expect(whatWasKeptFor("ticket")(world, "Ada")).toBe("abc123");
    });
  });

  describe("a record the site still has", () => {
    test("hands the record straight back", () => {
      const found = { id: 3, webhook_url: null };
      expect(stillThere(found, "Pottery")).toBe(found);
    });

    test("names what is gone when the record has vanished", () => {
      expect(() => stillThere(null, "Pottery")).toThrow(
        "The Pottery is gone altogether",
      );
    });

    test("treats nothing at all the same as nothing found", () => {
      expect(() => stillThere(undefined, "Weekend")).toThrow(
        "The Weekend is gone altogether",
      );
    });
  });

  describe("asking whether the site still offers something", () => {
    /** Asks about one page, against a lookup that always answers the same. */
    const asksGiven = (found: string | null) =>
      asksIfThereIs(() => Promise.resolve(found))(worldWith({}), "Directions");

    test("says yes when the lookup finds it", async () => {
      expect(await asksGiven("/admin/thing/1")).toBe(true);
    });

    test("says no when the lookup finds nothing", async () => {
      expect(await asksGiven(null)).toBe(false);
    });

    test("asks about the thing it was given", async () => {
      const asked: string[] = [];
      const asks = asksIfThereIs((_world, name) => {
        asked.push(name);
        return Promise.resolve(null);
      });
      await asks(worldWith({}), "Parking");
      expect(asked).toEqual(["Parking"]);
    });
  });

  describe("keeping what a journey answered", () => {
    test("keeps the answer under the name the story reads it by", async () => {
      const world = worldRemembering();
      await keepsAnswerAs("price summary", () => Promise.resolve("£9.00"))(
        world,
      );
      expect(world.things.require("told", "price summary")).toBe("£9.00");
    });

    test("hands the journey the world and everything after it", async () => {
      const given: unknown[] = [];
      const world = worldRemembering();
      await keepsAnswerAs("page", (...args: unknown[]) => {
        given.push(...args);
        return Promise.resolve("gone");
      })(world, "Directions", "directions");
      expect(given).toEqual([world, "Directions", "directions"]);
    });
  });

  describe("binding a helper as a Cucumber step", () => {
    test("passes the bound world ahead of step arguments and matches Cucumber arity", async () => {
      const world = worldRemembering();
      const bound = step(
        (givenWorld: TicketsWorld, label: string, count: number) => {
          givenWorld.things.remember("told", label, `${label}:${count}`);
          return Promise.resolve();
        },
      );
      expect(bound.length).toBe(2);
      await bound.call(world, "Pottery", 3);
      expect(world.things.require("told", "Pottery")).toBe("Pottery:3");
    });
  });
});
