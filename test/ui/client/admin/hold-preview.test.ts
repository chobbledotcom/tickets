import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { HoldPreview } from "#features/admin/servicing/hold-preview.tsx";
import { resolveBookingTimings } from "#shared/booking-timing.ts";
import { initHoldPreview } from "#src/ui/client/admin/hold-preview.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

const effect = "Customers cannot book these places after you save.";
const daily = "Places per day: Studio (2).";
const standard = "Standard places: Hall (1).";

describe("service event hold preview", () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  const draft = (mixed = false) => {
    const timing = resolveBookingTimings(
      mixed
        ? [
            { dayCount: 2, startDate: "2027-12-31" },
            { dayCount: 1, startDate: "2028-01-05" },
          ]
        : [],
    );
    const initialDraft = {
      daysValid: true,
      daysValue: "2",
      fields: [
        {
          daily: true,
          name: "Studio",
          rawQuantity: "2",
          savedRange: "Wednesday 5 January 2028",
        },
        { daily: false, name: "Hall", rawQuantity: "1" },
        { daily: true, name: "<b>Gym</b>", rawQuantity: "0" },
      ],
      mixed: timing.hasMixedTimings ? timing : null,
      startDate: "2027-12-31",
    };
    const window = dom.installDom(`
      <form id="servicing-form">
        <input name="startDate" value="2027-12-31">
        <input name="dayCount" type="number" min="1" max="90" value="2">
        <input name="studio" data-hold-daily data-hold-listing="Studio" data-hold-range="Wednesday 5 January 2028" value="2">
        <input name="hall" data-hold-listing="Hall" value="1">
        <input name="extra" data-hold-daily data-hold-listing="&lt;b&gt;Gym&lt;/b&gt;" value="0">
        ${HoldPreview({ draft: initialDraft, timing })}
      </form>`);
    initHoldPreview();
    const output = requireElement(window.document, "output");
    const edit = (name: string, value: string, event = "input") => {
      const field = requireElement<HTMLInputElement>(
        window.document,
        `[name="${name}"]`,
      );
      // single-assignment-ignore: Simulate an edit to the form.
      field.value = value;
      field.dispatchEvent(new window.Event(event, { bubbles: true }));
      return output.textContent;
    };
    return { edit, output };
  };

  it("shows the restored draft and updates the inclusive last day", () => {
    const { edit, output } = draft();
    expect(output.textContent).toBe(
      `${daily} Days: 2 (31 December 2027 – 1 January 2028). ${standard} ${effect}`,
    );
    expect(edit("startDate", "2028-01-01", "change")).toBe(
      `${daily} Days: 2 (1–2 January 2028). ${standard} ${effect}`,
    );
    expect(edit("dayCount", "90")).toBe(
      `${daily} Days: 90 (1 January – 30 March 2028). ${standard} ${effect}`,
    );
    expect(edit("dayCount", "")).toBe(
      `${daily} Days: 1 (Saturday 1 January 2028). ${standard} ${effect}`,
    );
  });

  it("keeps the selected quantities visible while the dates need repair", () => {
    const { edit } = draft();
    for (const value of ["0", "1.5", "91"]) {
      expect(edit("dayCount", value)).toBe(
        `${daily} Enter a whole number from 1 to 90 for Days. ${standard}`,
      );
    }
    edit("dayCount", "1");
    expect(edit("startDate", "2027-02-29")).toBe(
      `${daily} Enter a valid start date. ${standard}`,
    );
    expect(edit("startDate", "")).toBe(
      `${daily} Choose a start date for daily listings. ${standard}`,
    );
    expect(edit("studio", "0")).toBe(`${standard} ${effect}`);
    expect(edit("hall", "0")).toBe("You will hold no places.");
    expect(edit("hall", "")).toBe(
      "Enter a whole number of 0 or more for each quantity.",
    );
  });

  it("keeps saved days, applies the shared range to new holds and dates an empty job", () => {
    const { edit } = draft(true);
    expect(edit("extra", "1")).toBe(
      `Places per day: Studio (2) · Wednesday 5 January 2028, <b>Gym</b> (1) · 31 December 2027 – 1 January 2028. ${standard} ${effect}`,
    );
    expect(edit("startDate", "2028-01-01")).toBe(
      `Places per day: Studio (2), <b>Gym</b> (1). Days: 2 (1–2 January 2028). ${standard} ${effect}`,
    );
    edit("startDate", "2027-12-31");
    expect(edit("dayCount", "")).toBe(
      `Places per day: Studio (2), <b>Gym</b> (1). Days: 1 (Friday 31 December 2027). ${standard} ${effect}`,
    );
    expect(edit("dayCount", "1")).toBe(
      `Places per day: Studio (2), <b>Gym</b> (1). Days: 1 (Friday 31 December 2027). ${standard} ${effect}`,
    );
    edit("dayCount", "2");
    edit("extra", "0");
    expect(edit("studio", "0")).toBe(
      `Start date: Friday 31 December 2027. ${standard} ${effect}`,
    );
    expect(edit("hall", "0")).toBe(
      "Start date: Friday 31 December 2027. You will hold no places.",
    );
  });

  it("shows each daily quantity and treats listing names as text", () => {
    const { edit, output } = draft();
    edit("hall", "0");
    expect(edit("extra", "03")).toBe(
      `Places per day: Studio (2), <b>Gym</b> (3). Days: 2 (31 December 2027 – 1 January 2028). ${effect}`,
    );
    expect(output.querySelector("b")).toBeNull();
  });
});
