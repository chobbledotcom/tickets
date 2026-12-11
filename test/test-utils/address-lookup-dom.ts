import { setupPanel } from "#src/ui/client/admin/address-lookup.ts";
import { forEachMatch } from "#src/ui/client/dom.ts";
import {
  type DomInstaller,
  requireElement,
  waitUntilSettled,
} from "#test-utils/happy-dom.ts";

export const addressPanelHtml = `
  <fieldset data-address-lookup hidden data-searching="Searching…"
    data-error="Lookup failed" data-no-results="No addresses found"
    data-placeholder="Select an address…">
    <label>Postcode <input data-address-search type="text"></label>
    <button data-address-find type="button">Find</button>
    <label data-address-results-label hidden>
      Address <select data-address-results></select>
    </label>
    <p data-address-status hidden></p>
  </fieldset>`;

export const addressDiffHtml =
  '<output data-address-diff data-diff-heading="Differs:" hidden></output>';

export const addressFormHtml = (extras = ""): string =>
  `<form>${addressPanelHtml}<textarea name="address"></textarea>${extras}</form>`;

export const enhanceAddressPanels = (): void =>
  forEachMatch<HTMLElement>("[data-address-lookup]", setupPanel);

export const setupAddressForm = (
  installDom: DomInstaller["installDom"],
  extras = "",
) => {
  installDom(addressFormHtml(extras));
  enhanceAddressPanels();
  const form = requireElement<HTMLFormElement>(document, "form");
  const panel = requireElement<HTMLElement>(form, "[data-address-lookup]");
  return {
    findButton: requireElement<HTMLButtonElement>(panel, "[data-address-find]"),
    form,
    panel,
    resultsLabel: requireElement<HTMLLabelElement>(
      panel,
      "[data-address-results-label]",
    ),
    searchInput: requireElement<HTMLInputElement>(
      panel,
      "[data-address-search]",
    ),
    select: requireElement<HTMLSelectElement>(panel, "[data-address-results]"),
    status: requireElement<HTMLElement>(panel, "[data-address-status]"),
    textarea: requireElement<HTMLTextAreaElement>(
      form,
      'textarea[name="address"]',
    ),
  };
};

export const waitForAddressSearch = (findButton: HTMLButtonElement) =>
  waitUntilSettled(() => !findButton.disabled, "Address search");

type AddressSearchControls = {
  findButton: HTMLButtonElement;
  searchInput: HTMLInputElement;
};

export const searchForAddress = async (
  { findButton, searchInput }: AddressSearchControls,
  query = "SW1A 2AA",
): Promise<void> => {
  searchInput.value = query;
  findButton.click();
  await waitForAddressSearch(findButton);
};

export const chooseAddressLine = (
  select: HTMLSelectElement,
  line: string,
): void => {
  select.value = line;
  select.dispatchEvent(new Event("change", { bubbles: true }));
};
