/**
 * The server-rendered postcode search panel: gated on the configured
 * provider, hidden by default, carrying all client copy in data attributes,
 * and threaded onto the address field by getTicketFields. The address
 * textarea always stays editable.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import type { Field } from "#shared/forms/field.ts";
import { renderField, renderFields } from "#shared/forms/rendering.tsx";
import { storedListingFields } from "#shared/listings/fields.ts";
import { renderAddressLookupPanel } from "#templates/components/address-lookup.tsx";
import { getAddAttendeeFields } from "#templates/fields/add-attendee.ts";
import { getTicketFields } from "#templates/fields/ticket.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { loadRawSetting } from "#test-utils/settings-load.ts";

const enableProviderForTest = (): void => {
  settings.setForTest({ address_lookup_provider: "easypostcodes" });
};

afterEach(() => {
  settings.clearTestOverrides();
});

describe("renderAddressLookupPanel", () => {
  it("renders nothing while no provider is configured", () => {
    expect(renderAddressLookupPanel()).toBe("");
  });

  describeWithEnv("stored provider", { db: true }, () => {
    it("renders nothing for an unrecognised value", async () => {
      await loadRawSetting(CONFIG_KEYS.ADDRESS_LOOKUP_PROVIDER, "surprise");
      expect(renderAddressLookupPanel()).toBe("");
    });
  });

  it("renders a hidden panel with the provider's search copy", () => {
    enableProviderForTest();
    const html = renderAddressLookupPanel();
    expectIncludesAll(html, ["data-address-lookup", "hidden", ">Postcode<"]);
    // The search input carries no placeholder (the `data-placeholder` results
    // attribute is a different thing — hence the leading-space match).
    assert(!html.includes(" placeholder="));
    expectIncludesAll(html, [
      ">Find address<",
      "data-address-search",
      "data-address-results",
      "data-address-status",
      'data-searching="Searching…"',
      "data-no-results=",
      "data-error=",
      "data-placeholder=",
    ]);
  });

  it("never renders an Edit button — the textarea stays editable", () => {
    enableProviderForTest();
    assert(!renderAddressLookupPanel().includes("data-address-edit"));
  });

  it("pre-fills the search box from an address ending in a postcode", () => {
    enableProviderForTest();
    const html = renderAddressLookupPanel("1 High Street, London, SW1A 1AA");
    assertStringIncludes(html, 'value="SW1A 1AA"');
  });

  it("normalises the trailing postcode before pre-filling", () => {
    enableProviderForTest();
    const html = renderAddressLookupPanel("1 High Street, London, sw1a1aa");
    assertStringIncludes(html, 'value="SW1A 1AA"');
  });

  it("leaves the search box empty when the address has no trailing postcode", () => {
    enableProviderForTest();
    const html = renderAddressLookupPanel("1 High Street, London");
    assert(!html.includes("value="));
  });

  it("leaves the search box empty with no address given", () => {
    enableProviderForTest();
    assert(!renderAddressLookupPanel().includes("value="));
  });
});

describe("address field panel threading", () => {
  const addressField = (fields: Field[]): Field =>
    fields.find((f) => f.name === "address")!;

  it("public ticket fields attach the panel to the address field", () => {
    enableProviderForTest();
    const field = addressField(
      getTicketFields(storedListingFields("address"), false),
    );
    assertStringIncludes(field.beforeHtml ?? "", "data-address-lookup");
  });

  it("admin add-attendee fields attach the panel to the address field", () => {
    enableProviderForTest();
    const field = addressField(
      getAddAttendeeFields(storedListingFields("address"), false),
    );
    assertStringIncludes(field.beforeHtml ?? "", "data-address-lookup");
  });

  it("no provider means the plain field, with no panel attached", () => {
    const field = addressField(
      getTicketFields(storedListingFields("address"), false),
    );
    expect(field.beforeHtml).toBe(undefined);
  });

  it("other contact fields never carry the panel", () => {
    enableProviderForTest();
    const fields = getTicketFields(
      storedListingFields("email,phone,address"),
      false,
    );
    for (const field of fields.filter((f) => f.name !== "address")) {
      expect(field.beforeHtml).toBe(undefined);
    }
  });

  it("renderFields emits the panel directly before the address label", () => {
    enableProviderForTest();
    const html = renderFields(
      getTicketFields(storedListingFields("address"), false),
    );
    const panelAt = html.indexOf("data-address-lookup");
    const labelAt = html.indexOf('name="address"');
    expect(panelAt).toBeGreaterThan(-1);
    expect(panelAt).toBeLessThan(labelAt);
  });

  it("renderField puts beforeHtml ahead of the label element", () => {
    const html = renderField({
      beforeHtml: "<div>panel</div>",
      label: "Address",
      name: "address",
      type: "textarea",
    });
    expect(html.startsWith("<div>panel</div><label>")).toBe(true);
  });
});
