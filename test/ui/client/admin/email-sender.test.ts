import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { initEmailSender } from "#src/ui/client/admin/email-sender.ts";
import { setValue } from "#src/ui/client/dom.ts";
import {
  createDomInstaller,
  fireEvent,
  requireElement,
} from "#test-utils/happy-dom.ts";

const renderForm = (provider: string, sender: string): string => `
  <form id="settings-email">
    <label data-sender-error="Please enter a valid email address">
      <select name="emailProvider">
        <option value="" ${provider === "" ? "selected" : ""}>None</option>
        <option value="resend" ${provider === "resend" ? "selected" : ""}>Resend</option>
      </select>
    </label>
    <input name="emailFromAddress" type="text" value="${sender}" />
  </form>
`;

describe("initEmailSender", () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  it("does nothing when the email settings form is absent", () => {
    const window = dom.installDom("<div>No email settings</div>");
    initEmailSender();
    expect(window.document.body.textContent).toBe("No email settings");
  });

  it("clears the sender error on disconnect and restores it for a provider", () => {
    const window = dom.installDom(renderForm("resend", "not-an-email"));
    initEmailSender();

    const provider = requireElement<HTMLSelectElement>(
      window.document,
      'select[name="emailProvider"]',
    );
    const sender = requireElement<HTMLInputElement>(
      window.document,
      'input[name="emailFromAddress"]',
    );

    expect(sender.validationMessage).toBe("Please enter a valid email address");

    setValue(provider, "");
    fireEvent(provider, new window.Event("change"));
    expect(sender.validationMessage).toBe("");

    setValue(provider, "resend");
    fireEvent(provider, new window.Event("change"));
    expect(sender.validationMessage).toBe("Please enter a valid email address");

    setValue(sender, "tickets@example.com");
    fireEvent(sender, new window.Event("input"));
    expect(sender.validationMessage).toBe("");
  });
});
