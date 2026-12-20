import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type AdminAreasSpec,
  adminPathSegment,
  foldAdminAreas,
  ownerOnlyAudience,
} from "#shared/admin-surface/definitions.ts";
import { afterSavePath } from "#shared/admin-surface.ts";

const SPEC: AdminAreasSpec = {
  // An area whose routes mostly share one role, and one route that does not.
  holidays: {
    audience: ["owner"],
    view: { holidays: "/admin/holidays" },
    write: {
      holidayEdit: "/admin/holidays/:id/edit",
      holidayReport: { audience: ["manager"], pattern: "/admin/reports/:id" },
    },
  },
  // An area serving a segment with no page of its own.
  markdownPreview: { segments: ["markdown-preview"] },
  // An area whose extra segment sits beside the segment its own page serves.
  scanner: {
    audience: ["manager"],
    segments: ["scan"],
    view: { scanner: "/admin/listing/:id/scan" },
  },
};

const folded = foldAdminAreas(SPEC);

describe("foldAdminAreas", () => {
  it("gives a route the audience of the area that declares it", () => {
    expect(folded.destinations.holidayEdit!.audience).toEqual(["owner"]);
    expect(folded.destinations.holidays!.audience).toEqual(["owner"]);
  });

  it("keeps the audience a route declares for itself", () => {
    expect(folded.destinations.holidayReport!.audience).toEqual(["manager"]);
  });

  it("takes intent from the group the route is declared in", () => {
    expect(folded.destinations.holidays!.intent).toBe("view");
    expect(folded.destinations.holidayEdit!.intent).toBe("write-form");
    expect(folded.destinations.holidayReport!.intent).toBe("write-form");
  });

  it("names the area that declares each route", () => {
    expect(folded.destinations.holidayEdit!.area).toBe("holidays");
    expect(folded.destinations.scanner!.area).toBe("scanner");
  });

  it("carries the pattern through in both spellings", () => {
    expect(folded.destinations.holidays!.pattern).toBe("/admin/holidays");
    expect(folded.destinations.holidayReport!.pattern).toBe(
      "/admin/reports/:id",
    );
  });

  it("keys every route by its own id", () => {
    expect(Object.keys(folded.destinations).toSorted()).toEqual([
      "holidayEdit",
      "holidayReport",
      "holidays",
      "scanner",
    ]);
  });

  it("reads an area's segments from the patterns it declares", () => {
    // Two holidays routes share the "holidays" segment; the report adds one.
    expect(folded.areas.holidays).toEqual(["holidays", "reports"]);
  });

  it("adds a segment the area serves without a page", () => {
    expect(folded.areas.scanner).toEqual(["listing", "scan"]);
  });

  it("gives an area with no routes only the segments it declares", () => {
    expect(folded.areas.markdownPreview).toEqual(["markdown-preview"]);
  });
});

describe("a route's read-only switches", () => {
  const { destinations } = foldAdminAreas({
    scanner: {
      audience: ["manager"],
      write: {
        scan: {
          pattern: "/admin/scan",
          readOnlyGet: true,
          readOnlyWrite: "read-only",
        },
        scanReset: "/admin/scan/reset",
      },
    },
  });

  it("carries each switch a route declares", () => {
    expect(destinations.scan).toStrictEqual({
      area: "scanner",
      audience: ["manager"],
      id: "scan",
      intent: "write-form",
      pattern: "/admin/scan",
      readOnlyGet: true,
      readOnlyWrite: "read-only",
    });
  });

  it("leaves out each switch a route does not declare", () => {
    expect(destinations.scanReset).toStrictEqual({
      area: "scanner",
      audience: ["manager"],
      id: "scanReset",
      intent: "write-form",
      pattern: "/admin/scan/reset",
    });
  });
});

describe("a route's feature gate", () => {
  const { destinations } = foldAdminAreas({
    listings: {
      audience: ["owner"],
      write: {
        listingEdit: "/admin/listing/:id/edit",
        listingStock: {
          feature: "warehouse",
          pattern: "/admin/listing/:id/stock",
        },
      },
    },
    stock: {
      audience: ["owner", "manager"],
      feature: "warehouse",
      view: {
        stockItems: "/admin/stock/items",
      },
      write: {
        stockItemAttributes: {
          feature: "attributes",
          pattern: "/admin/stock/items/:id/attributes",
        },
        stockItemNew: "/admin/stock/items/new",
      },
    },
  });

  it("gives every route the feature of the area that declares it", () => {
    expect(destinations.stockItems!.features).toEqual(["warehouse"]);
    expect(destinations.stockItemNew!.features).toEqual(["warehouse"]);
  });

  it("combines a route feature with its area feature without duplicates", () => {
    expect(destinations.listingStock!.features).toEqual(["warehouse"]);
    expect(destinations.stockItemAttributes!.features).toEqual([
      "warehouse",
      "attributes",
    ]);
    const sameFeature = foldAdminAreas({
      stock: {
        audience: ["owner"],
        feature: "warehouse",
        view: {
          stockItems: {
            feature: "warehouse",
            pattern: "/admin/stock/items",
          },
        },
      },
    });
    expect(sameFeature.destinations.stockItems!.features).toEqual([
      "warehouse",
    ]);
  });

  it("leaves feature out when neither route nor area declares one", () => {
    expect(destinations.listingEdit).toStrictEqual({
      area: "listings",
      audience: ["owner"],
      id: "listingEdit",
      intent: "write-form",
      pattern: "/admin/listing/:id/edit",
    });
  });
});

describe("adminPathSegment", () => {
  it("picks the part after /admin", () => {
    expect(
      ["/admin", "/admin/", "/admin/settings", "/admin/listing/5/edit"].map(
        adminPathSegment,
      ),
    ).toEqual(["", "", "settings", "listing"]);
  });
});

describe("a route that names its after-save landing", () => {
  it("refuses a landing that no route declares", () => {
    expect(() =>
      foldAdminAreas({
        holidays: {
          audience: ["owner"],
          write: {
            holidayEdit: {
              afterSave: "nowhere",
              pattern: "/admin/holidays/:id/edit",
            },
          },
        },
      }),
    ).toThrow(
      'Admin route "holidayEdit" saves to "nowhere", which no route declares',
    );
  });

  it("resolves self-landings for record forms and collection lists", () => {
    const { destinations } = foldAdminAreas({
      holidays: {
        audience: ["owner"],
        view: {
          holidays: { afterSave: "holidays", pattern: "/admin/holidays" },
        },
        write: {
          holidayEdit: {
            afterSave: "holidayEdit",
            pattern: "/admin/holidays/:id/edit",
          },
        },
      },
    });
    expect(afterSavePath(destinations.holidays!, "groups", 7)).toBe(
      "/admin/holidays",
    );
    expect(afterSavePath(destinations.holidayEdit!, "holidays", 7)).toBe(
      "/admin/holidays/7/edit",
    );
  });

  it("refuses a landing that names two records", () => {
    // A saved record fills one parameter. Two would take the same id twice.
    expect(() =>
      foldAdminAreas({
        holidays: {
          audience: ["owner"],
          view: { holidayReport: "/admin/holidays/:id/report/:kind" },
          write: {
            holidayEdit: {
              afterSave: "holidayReport",
              pattern: "/admin/holidays/:id/edit",
            },
          },
        },
      }),
    ).toThrow(
      'Admin route "holidayEdit" saves to "holidayReport", which names more ' +
        "than one record",
    );
  });
});

describe("a table that declares one route twice", () => {
  it("refuses to fold, naming both areas", () => {
    expect(() =>
      foldAdminAreas({
        holidays: { audience: ["owner"], view: { report: "/admin/holidays" } },
        ledger: { audience: ["owner"], view: { report: "/admin/ledger" } },
      }),
    ).toThrow(
      'Admin route "report" is declared by both "holidays" and "ledger"',
    );
  });
});

describe("a table that declares one path twice", () => {
  it("refuses to fold, naming both routes", () => {
    // Two ids at one path would give the page two audiences, and the gate a
    // handler looks up by its own path would take whichever won the race.
    expect(() =>
      foldAdminAreas({
        holidays: {
          audience: ["owner"],
          view: { report: "/admin/holidays", summary: "/admin/holidays" },
        },
      }),
    ).toThrow(
      'Admin path "/admin/holidays" is declared by both "report" and "summary"',
    );
  });
});

describe("ownerOnlyAudience", () => {
  it("a gate that names the owner role refuses everyone else as owner-only", () => {
    expect(ownerOnlyAudience({ role: "owner", roles: undefined })).toBe(true);
    expect(ownerOnlyAudience({ role: "editor", roles: undefined })).toBe(false);
  });

  it("a gate that names one role owner-wide is owner-only", () => {
    expect(ownerOnlyAudience({ role: undefined, roles: ["owner"] })).toBe(true);
  });

  it("a gate naming owner among several roles is not owner-only", () => {
    expect(
      ownerOnlyAudience({ role: undefined, roles: ["owner", "editor"] }),
    ).toBe(false);
  });

  it("a gate with no audience spelled out is not owner-only", () => {
    expect(ownerOnlyAudience({ role: undefined, roles: undefined })).toBe(
      false,
    );
  });
});
