import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { initAttendeeDates } from "#src/ui/client/admin/attendee-dates.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

describe("attendee dates", () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  it("reveals length options with shared weekday labels and shows the availability notice on edits", () => {
    const window = dom.installDom(`
      <form>
        <input name="startDate" type="date" value="">
        <output data-availability-notice hidden>Notice</output>
        <label data-day-count-label>
          <select name="dayCount">
            <option value="1">1 day</option>
            <option value="3">3 days</option>
          </select>
        </label>
      </form>`);
    initAttendeeDates();
    const start = requireElement<HTMLInputElement>(
      window.document,
      'input[name="startDate"]',
    );
    const label = requireElement<HTMLElement>(
      window.document,
      "[data-day-count-label]",
    );
    const select = requireElement<HTMLSelectElement>(
      window.document,
      'select[name="dayCount"]',
    );
    const notice = requireElement<HTMLElement>(
      window.document,
      "[data-availability-notice]",
    );

    expect(label.hidden).toBe(true);
    expect(notice.hidden).toBe(true);

    // single-assignment-ignore: Simulate choosing a start date in happy-dom.
    start.value = "2028-02-28";
    start.dispatchEvent(new window.Event("input", { bubbles: true }));

    expect(label.hidden).toBe(false);
    expect(notice.hidden).toBe(false);
    expect(Array.from(select.options, (option) => option.textContent)).toEqual([
      "1 day: Monday 28 February 2028",
      "3 days: Wednesday 1 March 2028",
    ]);

    notice.hidden = true;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(notice.hidden).toBe(false);
  });

  it("is a no-op when the page has no startDate input or optional siblings", () => {
    dom.installDom("<form></form>");
    initAttendeeDates();

    const window = dom.installDom(
      '<form><input name="startDate" value="2026-07-01"></form>',
    );
    initAttendeeDates();
    const start = requireElement<HTMLInputElement>(
      window.document,
      'input[name="startDate"]',
    );
    start.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(start.value).toBe("2026-07-01");
  });
});
