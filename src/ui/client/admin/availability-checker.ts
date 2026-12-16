// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Persist the calendar availability checker's open state across a single
 * navigation.
 *
 * When the operator expands the checker and clicks a calendar day or create
 * button, the checker stays open on the next page. Closing it forgets that
 * preference. The flag is written only on `pagehide`, so it is short-lived.
 * The next load consumes it, so it never lingers once the checker closes.
 */

import { setDomProps } from "#src/ui/client/dom.ts";

const STORAGE_KEY = "calendar-availability-open";

export const initAvailabilityChecker = (): void => {
  const details = document.querySelector<HTMLDetailsElement>(
    "[data-availability-checker]",
  );
  if (!details) return;

  // Restore + consume: a flag set on the previous navigation re-opens the
  // checker, then is cleared so closing it later genuinely forgets it.
  if (localStorage.getItem(STORAGE_KEY) === "1") {
    setDomProps(details, { open: true });
    localStorage.removeItem(STORAGE_KEY);
  }

  // Closing forgets the preference immediately.
  details.addEventListener("toggle", () => {
    if (!details.open) localStorage.removeItem(STORAGE_KEY);
  });

  // Re-arm only as we navigate away, and only while still open.
  globalThis.addEventListener("pagehide", () => {
    if (details.open) localStorage.setItem(STORAGE_KEY, "1");
  });
};
