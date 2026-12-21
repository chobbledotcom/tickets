import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { discoverGraph } from "#scripts/fp.ts";
import {
  dimmingFor,
  EMPTY_SCREEN,
  type ModalScreen,
  type ScreenEvent,
  transitionScreen,
} from "#src/ui/client/admin/modal-focus.ts";
import type { ModalState } from "#src/ui/client/admin/modal-state.ts";

// Three windows expose the order of two survivors after a close. Only a moves.
const keys = ["a", "b", "c"];
const origin = Object.freeze({ left: 0, top: 0 });
const edge = Object.freeze({ left: 2, top: 2 });
const size = { height: 2, width: 2 };
const roomy = { height: 4, width: 4 };
const events: readonly ScreenEvent[] = [
  ...keys.flatMap((key): ScreenEvent[] => [
    { key, point: origin, type: "open" },
    { key, type: "raise" },
    { key, type: "close" },
  ]),
  { type: "focus-page" },
  { key: "a", point: edge, type: "open" },
  { key: "a", type: "minimise" },
  { key: "a", size, type: "restore", viewport: size },
  { key: "a", size, type: "restore", viewport: roomy },
  {
    key: "a",
    point: { left: 3, top: 3 },
    size,
    type: "move",
    viewport: roomy,
  },
  {
    sizes: new Map(keys.map((key) => [key, size])),
    type: "resize",
    viewport: size,
  },
];

// The small viewport fits only the origin. Both saved points fit the large one.
const position = (window: ModalState, event: ScreenEvent): ModalState => {
  if (event.type === "resize") return { ...window, point: origin };
  if (event.type === "focus-page" || event.key !== window.key) return window;
  const { expandedPoint, point } = window;
  switch (event.type) {
    case "minimise":
      return { ...window, expandedPoint: expandedPoint ?? point };
    case "move":
      return { ...window, point: edge };
    case "restore":
      if (expandedPoint === null) return window;
      return {
        ...window,
        expandedPoint: null,
        point: event.viewport === size ? origin : expandedPoint,
      };
    case "open":
    case "raise":
    case "close":
      return window;
  }
};

/** A raise or open puts one window above the survivors. A duplicate open
 * must keep the saved point, even after a drag or resize. */
const expectedScreen = (
  before: ModalScreen,
  event: ScreenEvent,
): ModalScreen => {
  const { windows, focus } = before;
  if (event.type === "focus-page") return { focus: "page", windows };
  if (
    event.type === "open" ||
    event.type === "raise" ||
    event.type === "close"
  ) {
    const others = windows.filter(({ key }) => key !== event.key);
    if (event.type === "close") {
      return { focus: others.length === 0 ? "page" : focus, windows: others };
    }
    const live = windows.find(({ key }) => key === event.key);
    if (live) return { focus: "window", windows: [...others, live] };
    if (event.type === "raise") return before;
    const top = { expandedPoint: null, key: event.key, point: event.point };
    return { focus: "window", windows: [...others, top] };
  }
  return { focus, windows: windows.map((window) => position(window, event)) };
};

it("keeps one bright part, order and restore points through every reachable window history", () => {
  expect(EMPTY_SCREEN).toEqual({ focus: "page", windows: [] });
  const { states } = discoverGraph(
    EMPTY_SCREEN,
    (screen) => JSON.stringify(screen),
    (before, _id, resolve) => {
      const { focus, windows } = before;
      Object.freeze(before);
      Object.freeze(windows);
      for (const window of windows) {
        Object.freeze(window);
        Object.freeze(window.point);
      }
      const bright = focus === "page" ? "page" : windows.at(-1)?.key;
      const dim = windows.map(({ key }) => key).filter((key) => key !== bright);
      expect(dimmingFor(before)).toEqual({
        page: bright !== "page",
        windows: new Set(dim),
      });
      return events.map((event) => {
        const expected = expectedScreen(before, event);
        const next = transitionScreen(before, event);
        expect(next).toEqual(expected);
        return resolve(next);
      });
    },
  );
  // Four nonempty stacks omit a. Eleven contain a, with two positions and
  // three saved states each. Both focus holders occur on each nonempty stack.
  expect(states).toHaveLength(1 + 2 * (4 + 11 * 2 * 3));
});
