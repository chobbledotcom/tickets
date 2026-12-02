import { expect } from "@std/expect";
import { afterEach, describe, it as test } from "@std/testing/bdd";
import { initAttendeeTotal } from "#src/ui/client/admin/attendee-total.ts";
import {
  createDomInstaller,
  fireEvent,
  requireElement,
} from "#test-utils/happy-dom.ts";

/** One listing row in the shape the create form renders. */
const row = (index: number, listingId: number, usualPrice: number): string => `
  <tr class="attendee-line" data-listing-id="${listingId}" data-usual-price="${usualPrice}">
    <td class="attendee-line-qty">
      <input class="line-qty" name="qty${index}" type="number" value="0">
      <label class="small"><input class="no-quantity-toggle" name="noqty${index}" type="checkbox" value="1">No quantity</label>
    </td>
    <td class="attendee-line-price">
      <input class="line-price" name="price${index}" type="number" value="">
    </td>
  </tr>`;

const TOTAL = (policy: string) => `
  <p class="attendee-total" data-currency="GBP" data-attendee-total
     data-tax-policy='${policy}' hidden>Total so far: <output></output></p>`;

describe("attendee total", () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  const setup = (policy = '{"mode":"none"}') => {
    const window = dom.installDom(`
      <form><table><tbody>${row(0, 1, 1000)}${row(1, 2, 250)}</tbody></table>
      ${TOTAL(policy)}</form>`);
    initAttendeeTotal();
    const document = window.document;
    const field = (name: string) =>
      requireElement<HTMLInputElement>(document, `[name="${name}"]`);
    const type = (name: string, value: string): void => {
      // single-assignment-ignore: typing sets the box value in the DOM
      field(name).value = value;
      fireEvent(field(name), new window.Event("input", { bubbles: true }));
    };
    const tick = (name: string): void => {
      // single-assignment-ignore: a click sets the box state in the DOM
      field(name).checked = !field(name).checked;
      fireEvent(field(name), new window.Event("change", { bubbles: true }));
    };
    const total = requireElement<HTMLElement>(
      document,
      "[data-attendee-total]",
    );
    const shown = () => ({
      hidden: total.hidden,
      text: requireElement(total, "output").textContent,
    });
    return { field, shown, tick, type };
  };

  test("does nothing on a page without the total", () => {
    const window = dom.installDom(
      "<form><input class='line-price' name='price0'></form>",
    );
    expect(() => initAttendeeTotal()).not.toThrow();
    const price = requireElement<HTMLInputElement>(window.document, "input");
    expect({ disabled: price.disabled, hidden: price.hidden }).toEqual({
      disabled: false,
      hidden: false,
    });
  });

  test("shows a zero total and hides every price box until a row books", () => {
    const { field, shown } = setup();
    expect(shown()).toEqual({ hidden: false, text: "£0" });
    for (const name of ["price0", "price1"]) {
      expect({
        disabled: field(name).disabled,
        hidden: field(name).hidden,
      }).toEqual({ disabled: true, hidden: true });
    }
  });

  test("adds each booked row at its usual or agreed price", () => {
    const { field, shown, type } = setup();
    type("qty0", "2");
    expect(shown().text).toBe("£20");
    expect(field("price0").hidden).toBe(false);
    expect(field("price0").disabled).toBe(false);
    expect(field("price1").hidden).toBe(true);
    type("qty1", "3");
    expect(shown().text).toBe("£27.50");
    type("price0", "12.50");
    expect(shown().text).toBe("£32.50");
  });

  test("bills the usual price while the agreed price is not valid yet", () => {
    const { shown, type } = setup();
    type("qty0", "1");
    type("price0", "12.505");
    expect(shown().text).toBe("£10");
  });

  test("counts a quantity that is not a whole number yet as none", () => {
    const { field, shown, type } = setup();
    type("qty0", "2");
    type("qty0", "1.5");
    expect(shown().text).toBe("£0");
    expect(field("price0").hidden).toBe(true);
  });

  test("a ticked No quantity box books nothing and hides the price box", () => {
    const { field, shown, tick, type } = setup();
    type("qty0", "2");
    type("price0", "5");
    tick("noqty0");
    expect(shown().text).toBe("£0");
    expect(field("price0").disabled).toBe(true);
    tick("noqty0");
    expect(shown().text).toBe("£10");
  });

  test("adds tax on top when the site adds tax to the total", () => {
    const { shown, type } = setup(
      '{"mode":"add_to_total","rateBasisPoints":2000}',
    );
    type("qty0", "2");
    expect(shown().text).toBe("£24");
  });

  test("keeps the total the same when tax is inside the price", () => {
    const { shown, type } = setup(
      '{"mode":"calculate_from_total","rateBasisPoints":2000}',
    );
    type("qty0", "2");
    expect(shown().text).toBe("£20");
  });

  test("refuses a tax rule it cannot read", () => {
    dom.installDom(`<form>${TOTAL('{"mode":"sometimes"}')}</form>`);
    expect(() => initAttendeeTotal()).toThrow();
  });
});
