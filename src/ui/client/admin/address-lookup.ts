// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Postcode address search — progressive enhancement for address textareas.
 *
 * When a lookup provider is configured, the server renders a hidden panel
 * directly above the address textarea. All copy lives in its markup and data
 * attributes. This script reveals the panel and calls the same-origin
 * GET /address-lookup endpoint so the provider API key never reaches the
 * browser. Searching fills a select with returned lines, and choosing one
 * fills the textarea.
 *
 * The textarea always stays editable: a search fills it in, but the customer
 * can type or correct the address at any point.
 */

// Type-only: erased at bundle time, so the server module never ships to the
// browser — the client just shares the endpoint's AddressMatch shape.
import type { AddressMatch } from "#shared/address-lookup/types.ts";
import { type StateCell, stateCell } from "#shared/fp-cells.ts";
import { createElement, setButtonBusy, setValue } from "#src/ui/client/dom.ts";
import { renderAddressDiff } from "./address-diff.ts";
import { findPinInputs } from "./pin-inputs.ts";

const ENDPOINT = "/address-lookup";

type LookupResponse = {
  addresses?: string[];
  matches?: AddressMatch[];
  error?: string;
};

type PanelParts = {
  panel: HTMLElement;
  searchInput: HTMLInputElement;
  findButton: HTMLButtonElement;
  resultsLabel: HTMLElement;
  select: HTMLSelectElement;
  status: HTMLElement;
  textarea: HTMLTextAreaElement;
  /** Each shown line's coordinates, remembered from the last search. */
  coordsByLine: StateCell<ReadonlyMap<string, AddressMatch>>;
};

/** Show a status message under the search box ("" hides it). */
const setStatus = (status: HTMLElement, message: string): void => {
  status.textContent = message;
  status.hidden = message === "";
};

/** Read one of the panel's server-rendered copy strings. */
const panelText = (panel: HTMLElement, key: string): string =>
  panel.dataset[key] ?? "";

/** Build one <option> (textContent assignment keeps the line inert). */
const addressOption = (line: string): HTMLOptionElement =>
  createElement("option", { textContent: line, value: line });

/** The disabled "Select an address…" placeholder heading the options. */
const placeholderOption = (panel: HTMLElement): HTMLOptionElement =>
  createElement("option", {
    textContent: panelText(panel, "placeholder"),
    value: "",
  });

/** Render a completed search: options into the select, or a "none found"
 *  status when the provider had no addresses for the search. */
const showResults = (
  parts: PanelParts,
  addresses: string[],
  matches: AddressMatch[] | undefined,
): void => {
  const { panel, resultsLabel, select, status } = parts;
  parts.coordsByLine.write(
    new Map((matches ?? []).map((match) => [match.line, match])),
  );
  if (addresses.length === 0) {
    setStatus(status, panelText(panel, "noResults"));
    return;
  }
  select.replaceChildren(
    placeholderOption(panel),
    ...addresses.map(addressOption),
  );
  resultsLabel.hidden = false;
  setStatus(status, "");
};

/** Run one search against the lookup endpoint. */
const search = async (parts: PanelParts): Promise<void> => {
  const { findButton, panel, resultsLabel, searchInput, status } = parts;
  const query = searchInput.value.trim();
  if (!query) return;
  resultsLabel.hidden = true;
  setStatus(status, panelText(panel, "searching"));
  setButtonBusy(findButton, true);
  try {
    const response = await fetch(
      `${ENDPOINT}?search=${encodeURIComponent(query)}`,
      { credentials: "same-origin" },
    );
    const data = (await response.json()) as LookupResponse;
    if (!response.ok || !data.addresses) {
      setStatus(status, data.error || panelText(panel, "error"));
      return;
    }
    showResults(parts, data.addresses, data.matches);
  } catch {
    setStatus(status, panelText(panel, "error"));
  } finally {
    setButtonBusy(findButton, false);
  }
};

/** Set an input's value and fire an input event so dependent enhancements
 * (the map, char counters) react straight away. */
const fillInput = (input: HTMLInputElement, value: string): void => {
  setValue(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

/** Update the page's lat/lng pin inputs for the chosen address. Sets the
 * match coordinates when present and clears them otherwise, so an old pin
 * never saves against a new address. Pages without the inputs are untouched. */
const fillCoordinates = (match: AddressMatch | undefined): void => {
  const inputs = findPinInputs();
  if (!inputs) return;
  const [lat, lng] =
    match?.lat && match.lng ? [match.lat, match.lng] : ["", ""];
  fillInput(inputs.latInput, lat);
  fillInput(inputs.lngInput, lng);
};

const chooseAddress = (parts: PanelParts): void => {
  const { resultsLabel, select, textarea } = parts;
  if (!select.value) return;
  const typed = textarea.value;
  setValue(textarea, select.value);
  resultsLabel.hidden = true;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  renderAddressDiff(typed, select.value);
  fillCoordinates(parts.coordsByLine.get().get(select.value));
};

/** Find the panel's controls and its form's address textarea. */
const collectParts = (panel: HTMLElement): PanelParts | null => {
  const searchInput = panel.querySelector<HTMLInputElement>(
    "[data-address-search]",
  );
  const findButton = panel.querySelector<HTMLButtonElement>(
    "[data-address-find]",
  );
  const resultsLabel = panel.querySelector<HTMLElement>(
    "[data-address-results-label]",
  );
  const select = panel.querySelector<HTMLSelectElement>(
    "[data-address-results]",
  );
  const status = panel.querySelector<HTMLElement>("[data-address-status]");
  const textarea = document.querySelector<HTMLTextAreaElement>(
    'textarea[name="address"]',
  );
  if (!searchInput || !findButton || !resultsLabel || !select || !status) {
    return null;
  }
  if (!textarea) return null;
  return {
    coordsByLine: stateCell<ReadonlyMap<string, AddressMatch>>(new Map()),
    findButton,
    panel,
    resultsLabel,
    searchInput,
    select,
    status,
    textarea,
  };
};

/** Reveal one panel and wire its search and selection behaviors. */
export const setupPanel = (panel: HTMLElement): void => {
  const parts = collectParts(panel);
  if (!parts) return;
  const { findButton, searchInput, select } = parts;
  panel.hidden = false;
  findButton.addEventListener("click", () => void search(parts));
  searchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void search(parts);
  });
  select.addEventListener("change", () => chooseAddress(parts));
};
