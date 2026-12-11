import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { initChildCompat } from "#src/ui/client/admin/child-compat.ts";
import { initChildRequired } from "#src/ui/client/admin/child-required.ts";
import {
  type ChildCompat,
  childPriceHtml,
  childQtyHtml,
  childSelectorHtml,
  dateHtml,
  dayCountHtml,
  hiddenQuantityHtml,
  namedControl,
  quantityHtml,
  soleChildHtml,
} from "#test-utils/booking-dom.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

const dom = createDomInstaller(["Event"]);

const installChildren = (children: string[], ...controls: string[]): void => {
  dom.installDom(
    controls.join("") + childSelectorHtml("101", children.join("")),
  );
};

const twoChildDateSetup = (): void =>
  installChildren(
    [
      childQtyHtml("101", "202", "1", false, {
        dates: ["2026-06-01", "2026-06-08"],
      }),
      childQtyHtml("101", "303", "1", false, { dates: ["2026-06-01"] }),
    ],
    dateHtml("2026-06-08", ["2026-06-01"]),
    quantityHtml("101", "2"),
  );

const soleSetup = (hidden = false): void =>
  installChildren(
    [soleChildHtml("101", "202", { dates: ["2026-06-01"] })],
    dateHtml("2026-06-08", ["2026-06-01"]),
    hidden ? hiddenQuantityHtml("101") : quantityHtml("101", "2"),
  );

const day2ChildSetup = (config: ChildCompat): void =>
  installChildren(
    [childQtyHtml("101", "202", "1", false, config)],
    dateHtml("2026-06-08"),
    dayCountHtml("2"),
    quantityHtml("101", "1"),
  );

const choose = (name: string, value: string): void => {
  const control = namedControl(name);
  control.value = value;
  control.dispatchEvent(new Event("change", { bubbles: true }));
};

const soleMarker = (): Element =>
  requireElement(document, '[data-sole-parent="101"]');

const expectChild202Enabled = (): void => {
  const child = namedControl("childQty101_202");
  expect(child.disabled).toBe(false);
  expect(child.value).toBe("1");
};

const expectParentRestoredOnCompatibleDate = (value: string): void => {
  choose("date", "2026-06-01");
  const parent = namedControl("quantity101");
  expect(parent.disabled).toBe(false);
  expect(parent.value).toBe(value);
};

describe("child date/span compatibility", () => {
  afterEach(dom.cleanup);

  it("does nothing when there is no child selector on the page", () => {
    dom.installDom(
      [
        dateHtml("2026-06-01"),
        quantityHtml("101", "1"),
        childQtyHtml("101", "202", "1", false, { dates: ["2026-06-08"] }),
      ].join(""),
    );

    initChildCompat();

    expectChild202Enabled();
  });

  it("disables and zeroes a child the selected date can't serve, keeping a compatible sibling enabled", () => {
    twoChildDateSetup();

    initChildCompat();

    expectChild202Enabled();
    expect(namedControl("childQty101_303").disabled).toBe(true);
    expect(namedControl("childQty101_303").value).toBe("0");
  });

  it("disables a child the selected day-count can't serve", () => {
    installChildren(
      [
        childQtyHtml("101", "202", "1", false, { spans: [1, 3] }),
        childQtyHtml("101", "303", "1", false, { spans: [1] }),
      ],
      dayCountHtml("3"),
      quantityHtml("101", "1"),
    );

    initChildCompat();

    expect(namedControl("childQty101_202").disabled).toBe(false);
    expect(namedControl("childQty101_303").disabled).toBe(true);
    expect(namedControl("childQty101_303").value).toBe("0");
  });

  it("re-enables a child when the buyer switches to a date both children support", () => {
    twoChildDateSetup();

    initChildCompat();
    expect(namedControl("childQty101_303").disabled).toBe(true);

    choose("date", "2026-06-01");

    expect(namedControl("childQty101_303").disabled).toBe(false);
  });

  it("never re-enables a server-disabled (sold-out) child", () => {
    installChildren(
      [childQtyHtml("101", "202", "0", true)],
      dateHtml("2026-06-01", ["2026-06-08"]),
      quantityHtml("101", "1"),
    );

    initChildCompat();
    expect(namedControl("childQty101_202").disabled).toBe(true);

    choose("date", "2026-06-08");
    expect(namedControl("childQty101_202").disabled).toBe(true);
  });

  it("zeroing an incompatible child notifies dependents so its price stops being required", () => {
    installChildren(
      [
        childQtyHtml("101", "202", "1", false, { dates: ["2026-06-01"] }),
        childPriceHtml("101", "202"),
      ],
      dateHtml("2026-06-08"),
      quantityHtml("101", "1"),
    );
    const price = namedControl("childPrice101_202");

    initChildRequired();
    expect(price.required).toBe(true);

    initChildCompat();

    expect(namedControl("childQty101_202").disabled).toBe(true);
    expect(namedControl("childQty101_202").value).toBe("0");
    expect(price.required).toBe(false);
  });

  it("does not notify dependents when an already-zero incompatible child is disabled", () => {
    installChildren(
      [childQtyHtml("101", "202", "0", false, { dates: ["2026-06-01"] })],
      dateHtml("2026-06-08"),
      quantityHtml("101", "1"),
    );
    const child = namedControl("childQty101_202");
    const listener = spy();
    child.addEventListener("change", listener);

    initChildCompat();

    expect(child.disabled).toBe(true);
    expect(listener.calls).toHaveLength(0);
  });

  it("a child with no date/span constraint stays enabled for any selection", () => {
    installChildren(
      [childQtyHtml("101", "202", "1", false, {})],
      dateHtml("2026-06-01"),
      dayCountHtml("2"),
      quantityHtml("101", "1"),
    );

    initChildCompat();

    expectChild202Enabled();
  });

  it("picks the date set matching the selected day-count for a customisable parent", () => {
    day2ChildSetup({
      dates: { "1": ["2026-06-08", "2026-06-09"], "2": ["2026-06-09"] },
      spans: [1, 2],
    });
    const child = namedControl("childQty101_202");

    initChildCompat();
    expect(child.disabled).toBe(true);
    expect(child.value).toBe("0");

    choose("dayCount", "1");
    expect(child.disabled).toBe(false);
  });

  it("flags and disables the parent when a sole child can't serve the selection", () => {
    soleSetup();

    initChildCompat();

    expect(namedControl("quantity101").disabled).toBe(true);
    expect(namedControl("quantity101").value).toBe("0");
    expect(soleMarker().getAttribute("data-sole-incompatible")).toBe("");
  });

  it("re-enables the parent and clears the flag when the sole child can serve the selection", () => {
    soleSetup();

    initChildCompat();
    expect(namedControl("quantity101").disabled).toBe(true);

    choose("date", "2026-06-01");

    expect(namedControl("quantity101").disabled).toBe(false);
    expect(soleMarker().hasAttribute("data-sole-incompatible")).toBe(false);
  });

  it("disables a sole child's parent outside the child's supported day-counts", () => {
    installChildren(
      [soleChildHtml("101", "202", { spans: [1, 2] })],
      dayCountHtml("3"),
      quantityHtml("101", "1"),
    );
    const parent = namedControl("quantity101");

    initChildCompat();
    expect(parent.disabled).toBe(true);

    choose("dayCount", "2");
    expect(parent.disabled).toBe(false);
    choose("dayCount", "1");
    expect(parent.disabled).toBe(false);
  });

  it("restores an auto-hidden sole-child parent quantity to 1 when the selection becomes compatible", () => {
    soleSetup(true);

    initChildCompat();
    expect(namedControl("quantity101").disabled).toBe(true);
    expect(namedControl("quantity101").value).toBe("0");

    expectParentRestoredOnCompatibleDate("1");
  });

  it("dispatches a change event after restoring the auto-hidden parent quantity", () => {
    soleSetup(true);
    initChildCompat();
    const parent = namedControl("quantity101");
    const listener = spy();
    parent.addEventListener("change", listener);

    choose("date", "2026-06-01");

    expect(parent.value).toBe("1");
    expect(listener.calls).toHaveLength(1);
  });

  it("does not clobber a visible sole-child parent quantity when the selection becomes compatible", () => {
    soleSetup();

    initChildCompat();
    expect(namedControl("quantity101").value).toBe("0");

    expectParentRestoredOnCompatibleDate("0");
  });

  it("leaves a date/span-constrained child enabled until a date and day-count are chosen", () => {
    installChildren(
      [
        childQtyHtml("101", "202", "1", false, {
          dates: ["2026-06-08"],
          spans: [3],
        }),
      ],
      dateHtml(""),
      dayCountHtml(""),
      quantityHtml("101", "1"),
    );

    initChildCompat();

    expectChild202Enabled();
  });

  it("disables a child whose selected span serves no date (empty per-span set)", () => {
    day2ChildSetup({
      dates: { "1": ["2026-06-08"], "2": [] },
    });

    initChildCompat();

    expect(namedControl("childQty101_202").disabled).toBe(true);
    expect(namedControl("childQty101_202").value).toBe("0");
  });

  it("leaves a child enabled when the selected day-count has no date entry", () => {
    installChildren(
      [
        childQtyHtml("101", "202", "1", false, {
          dates: { "1": ["2026-06-01"] },
        }),
      ],
      dateHtml("2026-06-08"),
      dayCountHtml("3"),
      quantityHtml("101", "1"),
    );

    initChildCompat();

    expectChild202Enabled();
  });

  it("leaves a multi-span child enabled until a day-count is chosen", () => {
    installChildren(
      [
        childQtyHtml("101", "202", "1", false, {
          dates: { "1": ["2026-06-01"], "2": ["2026-06-02"] },
        }),
      ],
      dateHtml("2026-06-08"),
      dayCountHtml(""),
      quantityHtml("101", "1"),
    );

    initChildCompat();

    expectChild202Enabled();
  });

  it("flags an incompatible sole child even when the parent has no quantity control", () => {
    installChildren(
      [soleChildHtml("101", "202", { dates: ["2026-06-01"] })],
      dateHtml("2026-06-08"),
    );

    initChildCompat();

    expect(soleMarker().getAttribute("data-sole-incompatible")).toBe("");
  });
});
