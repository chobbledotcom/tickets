import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  hasAnyListingDefault,
  LISTING_DEFAULT_FIELDS,
  type ListingDefaults,
  listingDefaultFieldClass,
  listingDefaultFormClasses,
  listingDefaultHintKey,
  listingDefaultInputName,
  listingDefaultLabelKey,
  parseListingDefaults,
  resolveListingDate,
  resolveListingDefaults,
  serializeListingDefaults,
  setListingDefaultFields,
  showUseDefaultsToggle,
} from "#shared/listings/defaults.ts";
import { testListing } from "#test-utils/factories.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["listing-defaults"]);

const messages = en as Record<string, string>;

const fullDefaults: ListingDefaults = {
  bookableDays: ["Monday", "Wednesday"],
  hidden: true,
  maximumDaysAfter: 30,
  minimumDaysBefore: 2,
  thankYouUrl: "https://example.com/thanks",
  usesLogistics: true,
  webhookUrl: "https://example.com/hook",
};

describe("shared > listing-defaults > resolveListingDefaults", () => {
  it("returns the listing unchanged when use_defaults is off", () => {
    const listing = testListing({ hidden: false, useDefaults: false });
    expect(resolveListingDefaults(listing, fullDefaults, true)).toBe(listing);
  });

  it("a narrow row inherits only the fields it selected", () => {
    // A read that selects some columns must come back with those columns'
    // effective values, and must not gain the ones it never asked for.
    const narrow = {
      bookableDays: ["Sunday"],
      id: 1,
      useDefaults: true,
    };

    const resolved = resolveListingDefaults(narrow, fullDefaults, true);

    expect(resolved.bookableDays).toEqual(["Monday", "Wednesday"]);
    expect(Object.keys(resolved).toSorted()).toEqual([
      "bookableDays",
      "id",
      "useDefaults",
    ]);
  });

  it("refuses to judge a rule on values the row did not select", () => {
    // hidden's rule reads months_per_unit, so a row carrying one without the
    // other cannot be resolved — that is a bug in the read, not a default-off.
    expect(() =>
      resolveListingDefaults(
        { hidden: false, id: 1, useDefaults: true },
        fullDefaults,
        true,
      ),
    ).toThrow("monthsPerUnit");
  });

  it("overlays every set default when use_defaults is on", () => {
    const listing = testListing({
      bookableDays: ["Sunday"],
      hidden: false,
      maximumDaysAfter: 90,
      minimumDaysBefore: 1,
      thankYouUrl: "",
      useDefaults: true,
      usesLogistics: false,
      webhookUrl: "",
    });
    const resolved = resolveListingDefaults(listing, fullDefaults, true);
    expect(resolved.bookableDays).toEqual(["Monday", "Wednesday"]);
    expect(resolved.hidden).toBe(true);
    expect(resolved.maximumDaysAfter).toBe(30);
    expect(resolved.minimumDaysBefore).toBe(2);
    expect(resolved.thankYouUrl).toBe("https://example.com/thanks");
    expect(resolved.usesLogistics).toBe(true);
    expect(resolved.webhookUrl).toBe("https://example.com/hook");
  });

  it("leaves fields without a default untouched", () => {
    const listing = testListing({
      hidden: false,
      useDefaults: true,
      usesLogistics: true,
    });
    // Only a webhook default is set — every other field keeps its own value.
    const resolved = resolveListingDefaults(
      listing,
      { webhookUrl: "https://example.com/only" },
      true,
    );
    expect(resolved.webhookUrl).toBe("https://example.com/only");
    expect(resolved.hidden).toBe(false);
    expect(resolved.usesLogistics).toBe(true);
  });

  it("does not apply the logistics default while logistics is off", () => {
    const listing = testListing({ useDefaults: true, usesLogistics: false });
    // hasLogistics off → the stored uses_logistics=true default stays inert.
    expect(
      resolveListingDefaults(listing, { usesLogistics: true }, false)
        .usesLogistics,
    ).toBe(false);
    // hasLogistics on → the default applies.
    expect(
      resolveListingDefaults(listing, { usesLogistics: true }, true)
        .usesLogistics,
    ).toBe(true);
  });

  it("never makes a renewal tier visible via a hidden default", () => {
    const tier = testListing({
      hidden: true,
      monthsPerUnit: 12,
      purchaseOnly: true,
      useDefaults: true,
    });
    // A "Hidden = No" default must not flip a renewal tier visible.
    expect(resolveListingDefaults(tier, { hidden: false }, true).hidden).toBe(
      true,
    );
    // A non-renewal listing still inherits the hidden default.
    const normal = testListing({ hidden: true, useDefaults: true });
    expect(resolveListingDefaults(normal, { hidden: false }, true).hidden).toBe(
      false,
    );
  });

  it("a renewal tier still inherits every non-hidden default", () => {
    // The hidden gate withholds only `hidden` — the rest of the overlay still
    // applies, so the gate must not suppress the whole fold for a tier.
    const tier = testListing({
      bookableDays: ["Sunday"],
      hidden: true,
      monthsPerUnit: 12,
      purchaseOnly: true,
      useDefaults: true,
      webhookUrl: "",
    });
    const resolved = resolveListingDefaults(
      tier,
      {
        bookableDays: ["Monday"],
        hidden: false,
        webhookUrl: "https://example.com/hook",
      },
      true,
    );
    expect(resolved.hidden).toBe(true); // withheld
    expect(resolved.webhookUrl).toBe("https://example.com/hook"); // applied
    expect(resolved.bookableDays).toEqual(["Monday"]); // applied
  });

  it("does not mutate the original listing", () => {
    const listing = testListing({ hidden: false, useDefaults: true });
    resolveListingDefaults(listing, { hidden: true }, true);
    expect(listing.hidden).toBe(false);
  });
});

describe("shared > listing-defaults > hasAnyListingDefault", () => {
  it("false for an empty defaults object", () => {
    expect(hasAnyListingDefault({})).toBe(false);
  });

  it("true when at least one default is set", () => {
    expect(hasAnyListingDefault({ hidden: false })).toBe(true);
  });
});

describe("shared > listing-defaults > setListingDefaultFields", () => {
  it("returns only the set fields, in display order", () => {
    const fields = setListingDefaultFields({
      hidden: true,
      usesLogistics: true,
    });
    // Display order is uses_logistics before hidden, regardless of insertion.
    expect(fields.map((f) => f.field)).toEqual(["usesLogistics", "hidden"]);
  });

  it("is empty when nothing is set", () => {
    expect(setListingDefaultFields({})).toEqual([]);
  });
});

describe("shared > listing-defaults > i18n + input-name builders", () => {
  const usesLogistics = LISTING_DEFAULT_FIELDS.find(
    (f) => f.field === "usesLogistics",
  ) as (typeof LISTING_DEFAULT_FIELDS)[number];

  it("builds the form input name from the field", () => {
    expect(listingDefaultInputName(usesLogistics)).toBe("defaultUsesLogistics");
  });

  it("builds the label key from the column", () => {
    expect(listingDefaultLabelKey(usesLogistics)).toBe(
      "listing_defaults.field.uses_logistics.label",
    );
  });

  it("builds the hint key from the column", () => {
    expect(listingDefaultHintKey(usesLogistics)).toBe(
      "listing_defaults.field.uses_logistics.hint",
    );
  });
});

describe("shared > listing-defaults > CSS marker classes", () => {
  it("kebab-cases the field name", () => {
    expect(listingDefaultFieldClass("usesLogistics")).toBe(
      "listing-form--default-uses-logistics",
    );
  });

  it("emits one class per set default", () => {
    expect(
      listingDefaultFormClasses({ hidden: true, usesLogistics: true }),
    ).toBe("listing-form--default-uses-logistics listing-form--default-hidden");
  });

  it("is empty when nothing is set", () => {
    expect(listingDefaultFormClasses({})).toBe("");
  });
});

describe("shared > listing-defaults > parse/serialize round-trip", () => {
  it("round-trips a full defaults object", () => {
    const json = serializeListingDefaults(fullDefaults);
    expect(parseListingDefaults(json)).toEqual(fullDefaults);
  });

  it("round-trips a single-field default through storage", () => {
    const json = serializeListingDefaults({ minimumDaysBefore: 3 });
    expect(json).toBe('{"minimumDaysBefore":3}');
    expect(parseListingDefaults(json)).toEqual({ minimumDaysBefore: 3 });
  });

  it("serialize persists only the configured keys", () => {
    expect(serializeListingDefaults({ hidden: true })).toBe('{"hidden":true}');
    expect(serializeListingDefaults({})).toBe("{}");
  });

  it("an absent setting parses to no defaults", () => {
    // The getter passes through whatever the snapshot holds; before any save
    // that is undefined (and an empty string for a cleared key).
    expect(parseListingDefaults(undefined)).toEqual({});
    expect(parseListingDefaults("")).toEqual({});
  });

  it("rejects malformed JSON and invalid stored fields", () => {
    expect(() => parseListingDefaults("{")).toThrow(
      /^Invalid stored JSON in settings\.listing_defaults:/,
    );
    expect(() => parseListingDefaults('{"bookableDays":["Monday",2]}')).toThrow(
      "Invalid stored JSON in settings.listing_defaults",
    );
    expect(() => parseListingDefaults('{"hidden":"yes"}')).toThrow(
      "Invalid stored JSON in settings.listing_defaults",
    );
    expect(() => parseListingDefaults('{"minimumDaysBefore":-1}')).toThrow();
    expect(() => parseListingDefaults('{"maximumDaysAfter":-1}')).toThrow();
  });

  it("allows zero-day booking windows", () => {
    expect(
      parseListingDefaults(
        serializeListingDefaults({
          maximumDaysAfter: 0,
          minimumDaysBefore: 0,
        }),
      ),
    ).toEqual({ maximumDaysAfter: 0, minimumDaysBefore: 0 });
  });

  it("names the setting when serialization rejects invalid defaults", () => {
    expect(() =>
      serializeListingDefaults(JSON.parse('{"hidden":"yes"}')),
    ).toThrow(/^Invalid value for stored JSON in settings\.listing_defaults$/);
  });
});

describe("shared > listing-defaults > LISTING_DEFAULT_FIELDS", () => {
  it("every field maps a unique key and column", () => {
    const keys = LISTING_DEFAULT_FIELDS.map((f) => f.key);
    const fields = LISTING_DEFAULT_FIELDS.map((f) => f.field);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(fields).size).toBe(fields.length);
  });

  it("every field has a label and hint translation", () => {
    // The label/hint keys are built dynamically, so the static forward i18n
    // coverage scan can't verify them — adding a field without translations
    // (as `hidden` once was) would otherwise ship a raw key to the page. With
    // t() now throwing on a missing key, this guards the whole set at its source.
    const missing = LISTING_DEFAULT_FIELDS.flatMap((f) =>
      [listingDefaultLabelKey(f), listingDefaultHintKey(f)].filter(
        (key) => !(key in messages),
      ),
    );
    expect(missing).toEqual([]);
  });
});

describe("shared > listing-defaults > resolveListingDate", () => {
  it("a daily listing's date reads as empty", () => {
    const listing = testListing({
      date: "2020-06-15T18:00:00.000Z",
      listingType: "daily",
    });
    expect(resolveListingDate(listing).date).toBe("");
  });

  it("a standard listing keeps its own date", () => {
    const listing = testListing({
      date: "2020-06-15T18:00:00.000Z",
      listingType: "standard",
    });
    expect(resolveListingDate(listing)).toBe(listing);
  });

  it("a narrow row that never selected a date needs no overlay", () => {
    const narrow = { id: 1, listing_type: "daily" as const };
    expect(resolveListingDate(narrow)).toBe(narrow);
  });

  it("a narrow row selects listing_type beside date or cannot be resolved", () => {
    expect(() =>
      resolveListingDate({ date: "2020-06-15T18:00:00.000Z", id: 1 }),
    ).toThrow("listingType");
  });
});

describe("showUseDefaultsToggle", () => {
  it("the toggle shows once a default exists, unless the writer cannot set it", () => {
    const defaults: ListingDefaults = { hidden: true };
    const locked = new Map([["useDefaults", "editor"]] as const);
    expect([
      showUseDefaultsToggle(new Map(), defaults),
      showUseDefaultsToggle(new Map(), {}),
      showUseDefaultsToggle(locked, defaults),
    ]).toEqual([true, false, false]);
  });
});
