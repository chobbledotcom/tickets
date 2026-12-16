// effects: pure
/// <reference lib="dom" />
/**
 * "The chosen address differs from what is typed" notice. When a postcode
 * search replaces a hand-typed address, this highlights words missing from
 * the typed text so the operator sees corrections at a glance.
 *
 * Rendered into the Logistics tab's `[data-address-diff]` output with the
 * server-translated heading from `data-diff-heading`. Pages without that
 * element skip the notice.
 */

import { follow, unfold } from "#shared/fp-cells.ts";

/** A run of consecutive words that are all changed or all unchanged. */
export type DiffRun = { text: string; changed: boolean };

const comparableWord = (word: string): string =>
  word.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Split the chosen address into runs, marking each word that does not appear
 * anywhere in the typed address. Word-set comparison (not position) keeps
 * reordered parts unmarked — only genuinely new words light up.
 */
export const diffAddressWords = (typed: string, chosen: string): DiffRun[] => {
  const typedWords = new Set(
    typed.split(/\s+/).map(comparableWord).filter(Boolean),
  );
  const tagged = chosen
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => ({ changed: !typedWords.has(comparableWord(word)), word }));
  return unfold(0, (start) => {
    const first = tagged[start];
    if (first === undefined) return null;
    const end = follow(start + 1, (index) =>
      tagged[index]?.changed === first.changed ? index + 1 : undefined,
    );
    return {
      next: end,
      value: {
        changed: first.changed,
        text: tagged
          .slice(start, end)
          .map(({ word }) => word)
          .join(" "),
      },
    };
  });
};

/** One rendered run: a <mark> for changed words, a plain <span> otherwise.
 * The trailing space keeps the words apart between elements. */
const runElement = (run: DiffRun): HTMLElement => {
  const element = document.createElement(run.changed ? "mark" : "span");
  element.textContent = `${run.text} `;
  return element;
};

/**
 * Show (or hide) the differences notice after a search result was chosen.
 * Nothing to say — no notice element, nothing previously typed, or an
 * identical choice — hides it.
 */
export const renderAddressDiff = (typed: string, chosen: string): void => {
  const output = document.querySelector<HTMLElement>("[data-address-diff]");
  if (!output) return;
  const runs = diffAddressWords(typed, chosen);
  const changed = runs.some((run) => run.changed);
  if (!typed.trim() || !changed) {
    output.hidden = true;
    return;
  }
  const heading = document.createElement("strong");
  heading.textContent = `${output.dataset.diffHeading ?? ""} `;
  output.replaceChildren(heading, ...runs.map(runElement));
  output.hidden = false;
};
