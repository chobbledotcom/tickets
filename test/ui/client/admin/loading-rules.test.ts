import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  isDownloadPath,
  isNavigatingClick,
  isNavigatingGetForm,
  isSubmitButton,
  type LinkClickInfo,
  NAV_LOADING_DELAY_MS,
} from "#src/ui/client/admin/loading-rules.ts";

const BASE = "https://shop.example/admin/listings?page=2";

const linkClick = (overrides: Partial<LinkClickInfo> = {}): LinkClickInfo => ({
  altKey: false,
  button: 0,
  ctrlKey: false,
  download: false,
  href: "/admin/attendees",
  locationHref: BASE,
  metaKey: false,
  shiftKey: false,
  target: "",
  ...overrides,
});

describe("loading rules", () => {
  test("waits 250ms before showing the page navigation bar", () => {
    expect(NAV_LOADING_DELAY_MS).toBe(250);
  });

  describe("isDownloadPath", () => {
    for (const path of [
      "/admin/listings/csv",
      "/admin/listing/4/attendees.csv",
      "/admin/catalog/export",
      "/admin/backup/download/site.zip",
      "/attachment/99",
      "/wallet/abc123.pkpass",
      "/feeds/listings.ics",
    ]) {
      test(`marks ${path} as a download`, () => {
        expect(isDownloadPath(path)).toBe(true);
      });
    }

    for (const path of [
      "/admin/listings",
      "/admin/backup",
      "/admin/listings/export-notes",
      "/admin/csv-help",
      "/ticket/summer-camp",
    ]) {
      test(`treats ${path} as a normal page`, () => {
        expect(isDownloadPath(path)).toBe(false);
      });
    }
  });

  describe("isNavigatingClick", () => {
    for (const [label, overrides] of [
      ["a normal internal link", {}],
      ["a link with explicit _self target", { target: "_self" }],
      ["a link with uppercase _SELF target", { target: "_SELF" }],
      ["a plain http link", { href: "http://localhost:3000/admin/attendees" }],
      ["a link to another origin", { href: "https://stripe.com/checkout" }],
      [
        "a link that reloads the current page without a hash",
        { href: "/admin/listings?page=2" },
      ],
      [
        "a link to a different path with a hash",
        { href: "/admin/attendees#top" },
      ],
      [
        "a link to the same path with a different query and a hash",
        { href: "/admin/listings?page=3#row-1" },
      ],
    ] as const) {
      test(`accepts ${label}`, () => {
        expect(isNavigatingClick(linkClick(overrides))).toBe(true);
      });
    }

    for (const [label, overrides] of [
      ["a middle click", { button: 1 }],
      ["a right click", { button: 2 }],
      ["a Ctrl-click", { ctrlKey: true }],
      ["a Meta-click", { metaKey: true }],
      ["a Shift-click", { shiftKey: true }],
      ["an Alt-click", { altKey: true }],
      ["a link with download attribute", { download: true }],
      ["a link opening in a new tab", { target: "_blank" }],
      ["a link targeting a named frame", { target: "preview" }],
      ["a link with no href", { href: null }],
      ["a link with a blank href", { href: "   " }],
      ["a mailto link", { href: "mailto:hello@example.com" }],
      ["a tel link", { href: "tel:+441234567890" }],
      ["a javascript link", { href: "javascript:void(0)" }],
      ["a same-page hash link", { href: "#main-content" }],
      [
        "an absolute URL pointing to a hash on the current page",
        { href: `${BASE}#section` },
      ],
      ["a CSV download link", { href: "/admin/listings/csv" }],
      ["a backup zip download link", { href: "/admin/backup/download/db.zip" }],
      ["an attachment download link", { href: "/attachment/12?sig=abc" }],
      ["a wallet pass link", { href: "/wallet/token.pkpass" }],
      ["an ICS calendar feed link", { href: "/feeds/listings.ics" }],
      [
        "an unparseable URL",
        { href: "http://[::1", locationHref: "not-a-url" },
      ],
    ] as const) {
      test(`ignores ${label}`, () => {
        expect(isNavigatingClick(linkClick(overrides))).toBe(false);
      });
    }
  });

  describe("isNavigatingGetForm", () => {
    for (const [label, form, expected] of [
      ["a GET form with default target", { method: "get", target: "" }, true],
      [
        "an uppercase GET form with _self target",
        { method: "GET", target: "_self" },
        true,
      ],
      ["a POST form", { method: "post", target: "" }, false],
      [
        "a GET form opening in a new tab",
        { method: "get", target: "_blank" },
        false,
      ],
    ] as const) {
      test(`${expected ? "accepts" : "ignores"} ${label}`, () => {
        expect(isNavigatingGetForm(form)).toBe(expected);
      });
    }
  });

  describe("isSubmitButton", () => {
    for (const [label, control, expected] of [
      [
        "an enabled button with type submit",
        { disabled: false, tagName: "BUTTON", type: "submit" },
        true,
      ],
      [
        "an enabled button with omitted type",
        { disabled: false, tagName: "button", type: "" },
        true,
      ],
      [
        "a disabled submit button",
        { disabled: true, tagName: "BUTTON", type: "submit" },
        false,
      ],
      [
        "a plain type=button",
        { disabled: false, tagName: "BUTTON", type: "button" },
        false,
      ],
      [
        "a reset button",
        { disabled: false, tagName: "BUTTON", type: "reset" },
        false,
      ],
      [
        "a text input",
        { disabled: false, tagName: "INPUT", type: "text" },
        false,
      ],
    ] as const) {
      test(`${expected ? "accepts" : "rejects"} ${label}`, () => {
        expect(isSubmitButton(control)).toBe(expected);
      });
    }
  });
});
