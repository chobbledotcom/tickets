import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { initTicketQuantityRequired } from "#src/ui/client/admin/ticket-quantity-required.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

describe("ticket quantity required", () => {
  const dom = createDomInstaller();
  const ticketOrder =
    'data-ticket-order data-quantity-error="Please select at least one ticket"';
  afterEach(() => dom.cleanup());

  const setupForm = (html: string) => {
    const window = dom.installDom(html);
    const form = window.document.querySelector("form")!;
    initTicketQuantityRequired();
    return {
      form,
      submit: () => {
        const event = new window.Event("submit", { cancelable: true });
        form.dispatchEvent(event);
        return event;
      },
      window,
    };
  };

  it("leaves forms without ticket quantities unchanged", () => {
    const { form, submit } = setupForm(`
      <form data-ticket-order><input name="quantityNote" value="0"></form>
    `);
    const event = submit();

    expect(event.defaultPrevented).toBe(false);
    expect(form.querySelector("[role=alert]")).toBeNull();
  });

  it("allows zero quantities outside a public order form", () => {
    const { form, submit } = setupForm(`
      <form id="servicing-form"><input name="quantity1" value="0"></form>
    `);

    expect(submit().defaultPrevented).toBe(false);
    expect(form.querySelector("[role=alert]")).toBeNull();
  });

  it("allows submission when any ticket quantity is positive", () => {
    const { form, submit, window } = setupForm(`
      <form ${ticketOrder}>
        <input name="quantity1" value="invalid">
        <select name="quantity2"><option selected value="2">2</option></select>
      </form>
    `);
    const quantity = form.querySelector("select")!;

    quantity.dispatchEvent(new window.Event("change"));
    const event = submit();

    expect(event.defaultPrevented).toBe(false);
    expect(form.querySelector("[role=alert]")).toBeNull();
  });

  it("allows submission when a package quantity is positive", () => {
    const { form, submit } = setupForm(`
      <form ${ticketOrder}>
        <select name="quantity1"><option selected value="0">0</option></select>
        <select name="packageQuantity2"><option selected value="1">1</option></select>
      </form>
    `);

    const event = submit();

    expect(event.defaultPrevented).toBe(false);
    expect(form.querySelector("[role=alert]")).toBeNull();
  });

  it("allows leading-zero quantities accepted by the server", () => {
    const { form, submit } = setupForm(`
      <form ${ticketOrder}><input name="quantity1" value="01"></form>
    `);

    const event = submit();

    expect(event.defaultPrevented).toBe(false);
    expect(form.querySelector("[role=alert]")).toBeNull();
  });

  it("shows the form's message for malformed ticket quantities", () => {
    const { form, submit, window } = setupForm(`
      <form data-ticket-order data-quantity-error="Choisissez un billet.">
        <input name="quantity1" value="1invalid">
        <input name="quantity2" value="9007199254740992">
      </form>
    `);
    window.HTMLElement.prototype.scrollIntoView = () => {};

    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    expect(form.querySelector("[role=alert]")?.textContent).toBe(
      "Choisissez un billet.",
    );
  });

  it("blocks submission and shows one error when no tickets are selected", () => {
    const { form, submit, window } = setupForm(`
      <form ${ticketOrder}>
        <p>Tickets</p>
        <input name="quantity1" value="invalid">
        <input name="quantity2" value="-1">
        <select name="quantity3"><option selected value="0">0</option></select>
      </form>
    `);
    let scrollCount = 0;
    window.HTMLElement.prototype.scrollIntoView = () => {
      scrollCount += 1;
    };

    const first = submit();
    const second = submit();

    const errors = form.querySelectorAll('[role="alert"]');
    expect(first.defaultPrevented).toBe(true);
    expect(second.defaultPrevented).toBe(true);
    expect(errors.length).toBe(1);
    expect(errors[0]!.className).toBe("error");
    expect(errors[0]!.textContent).toBe("Please select at least one ticket");
    expect(form.firstElementChild).toBe(errors[0]);
    expect(scrollCount).toBe(2);
  });

  it("recreates a removed error after another invalid submission", () => {
    const { form, submit, window } = setupForm(`
      <form ${ticketOrder} action="/custom-order">
        <select name="quantity1"><option selected value="0">0</option></select>
      </form>
    `);
    const quantity = form.querySelector("select")!;
    window.HTMLElement.prototype.scrollIntoView = () => {};
    submit();

    quantity.dispatchEvent(new window.Event("change"));
    expect(form.querySelector("[role=alert]")).toBeNull();

    submit();
    expect(form.querySelector("[role=alert]")?.textContent).toBe(
      "Please select at least one ticket",
    );
  });
});
