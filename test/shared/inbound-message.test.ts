/**
 * The shared pieces of the "send us a message" email forms: the message-field
 * validator, the HTML/plain-text notification body builders, provider
 * resolution, and the low-level send.
 *
 * The builders lock the free-text length rule, the exact body layout, and —
 * most importantly — that every caller-supplied value is HTML-escaped in the
 * HTML body so a submitted message can't inject markup into the notification
 * email. The IO helpers lock the provider fallback (settings → host env, with a
 * logged miss) and that a send is judged delivered only on a below-300 response.
 */

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { type EmailConfig, hostEmail } from "#shared/email.ts";
import {
  buildMessageHtml,
  buildMessageText,
  deliverMessage,
  type MessageResult,
  messageFailureText,
  resolveMessageEmailConfig,
  validateMessageText,
} from "#shared/inbound-message.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { emailTestSandbox, validEmail } from "#test-utils/email.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";

describe("inbound-message", () => {
  it("messageFailureText returns localized failure and unknown copy", () => {
    expect(messageFailureText("failed")).toBe(
      "Sorry, your message could not be sent. Please try again later.",
    );
    expect(messageFailureText("unknown")).toBe(
      "We cannot tell if your message went through. Do not send it again.",
    );
  });

  describe("validateMessageText", () => {
    it("rejects an empty message", () => {
      expect(validateMessageText("")).toBe("Please enter a message.");
    });

    it("accepts a normal message", () => {
      expect(validateMessageText("Hello there")).toBeNull();
    });

    it("accepts a message exactly at the length limit", () => {
      expect(validateMessageText("a".repeat(MAX_TEXTAREA_LENGTH))).toBeNull();
    });

    it("rejects a message one character over the limit", () => {
      expect(validateMessageText("a".repeat(MAX_TEXTAREA_LENGTH + 1))).toBe(
        `Message must be ${MAX_TEXTAREA_LENGTH} characters or fewer.`,
      );
    });
  });

  describe("buildMessageHtml", () => {
    it("lays out intro, from, and message with no warning", () => {
      const html = buildMessageHtml(
        { fromLabel: "a@b.com", message: "hello", warning: null },
        "New message",
      );
      expect(html).toBe(
        "<p>New message</p>" +
          "<p><strong>From:</strong> a@b.com</p>" +
          "<p><strong>Message:</strong></p><p>hello</p>",
      );
    });

    it("prepends a bold warning paragraph when one is given", () => {
      const html = buildMessageHtml(
        { fromLabel: "a@b.com", message: "hello", warning: "Heads up" },
        "New message",
      );
      expect(html).toBe(
        "<p><strong>Heads up</strong></p>" +
          "<p>New message</p>" +
          "<p><strong>From:</strong> a@b.com</p>" +
          "<p><strong>Message:</strong></p><p>hello</p>",
      );
    });

    it("turns newlines in the message into <br>", () => {
      const html = buildMessageHtml(
        { fromLabel: "a@b.com", message: "line1\nline2", warning: null },
        "New message",
      );
      expect(html).toBe(
        "<p>New message</p>" +
          "<p><strong>From:</strong> a@b.com</p>" +
          "<p><strong>Message:</strong></p><p>line1<br>line2</p>",
      );
    });

    it("HTML-escapes the intro, from label, message, and warning", () => {
      const html = buildMessageHtml(
        { fromLabel: "<a>", message: '1 < 2 & "q"', warning: "<b>" },
        "in<ro",
      );
      expect(html).toBe(
        "<p><strong>&lt;b&gt;</strong></p>" +
          "<p>in&lt;ro</p>" +
          "<p><strong>From:</strong> &lt;a&gt;</p>" +
          "<p><strong>Message:</strong></p><p>1 &lt; 2 &amp; &quot;q&quot;</p>",
      );
    });
  });

  describe("buildMessageText", () => {
    it("lays out intro, from, and message with no warning", () => {
      const text = buildMessageText(
        { fromLabel: "a@b.com", message: "hello", warning: null },
        "New message",
      );
      expect(text).toBe("New message\n\nFrom: a@b.com\n\nMessage:\nhello");
    });

    it("prepends the warning followed by a blank line", () => {
      const text = buildMessageText(
        { fromLabel: "a@b.com", message: "hello", warning: "Heads up" },
        "New message",
      );
      expect(text).toBe(
        "Heads up\n\nNew message\n\nFrom: a@b.com\n\nMessage:\nhello",
      );
    });

    it("leaves the plain-text body unescaped", () => {
      const text = buildMessageText(
        { fromLabel: "<a>", message: "1 < 2", warning: null },
        "intro",
      );
      expect(text).toBe("intro\n\nFrom: <a>\n\nMessage:\n1 < 2");
    });
  });

  describe("resolveMessageEmailConfig", () => {
    const sandbox = emailTestSandbox();
    const errors = setupErrorSpy();
    afterEach(sandbox.teardown);

    const hostConfig: EmailConfig = {
      apiKey: "host-key",
      fromAddress: validEmail("host-sender@sending.test"),
      provider: "resend",
    };

    it("falls back to the host provider config when settings has none", async () => {
      settings.setForTest({ email_api_key: "", email_provider: "" });
      hostEmail.setOverride(hostConfig);
      expect(await resolveMessageEmailConfig()).toEqual(hostConfig);
      // The "no provider" miss must not be logged when one was resolved.
      expect(errors.contains("no email provider configured")).toBe(false);
    });

    it("prefers the settings provider config over the host one", async () => {
      settings.setForTest({
        business_email: "owner@example.com",
        email_api_key: "settings-key",
        email_provider: "resend",
      });
      hostEmail.setOverride(hostConfig);
      expect(await resolveMessageEmailConfig()).toEqual({
        apiKey: "settings-key",
        fromAddress: validEmail("owner@example.com"),
        provider: "resend",
      });
    });

    it("returns null and logs the miss when no provider is configured", async () => {
      settings.setForTest({ email_api_key: "", email_provider: "" });
      hostEmail.setOverride(null);
      expect(await resolveMessageEmailConfig()).toBeNull();
      expect(
        errors.contains("message form: no email provider configured"),
      ).toBe(true);
    });
  });

  describe("deliverMessage", () => {
    const sandbox = emailTestSandbox();
    afterEach(sandbox.teardown);

    const config: EmailConfig = {
      apiKey: "key",
      fromAddress: validEmail("sender@sending.test"),
      provider: "resend",
    };
    const opts = () => ({
      body: {
        fromLabel: "visitor@example.com",
        message: "Hello",
        warning: null,
      },
      intro: "New message",
      subject: "A subject",
      to: validEmail("dest@example.com"),
    });

    /** Stub the provider to answer `status` and return deliverMessage's verdict. */
    const deliverWith = (status: number): Promise<MessageResult> => {
      sandbox.captureFetchCall(status);
      return deliverMessage(config, opts());
    };

    it("sends the full built payload to the provider on success", async () => {
      const captured = sandbox.captureFetchCall(200);
      expect(await deliverMessage(config, opts())).toBe("sent");
      expect(captured.url).toBe("https://api.resend.com/emails");
      expect(captured.body.to).toEqual(["dest@example.com"]);
      expect(captured.body.from).toBe("sender@sending.test");
      expect(captured.body.subject).toBe("A subject");
      expect(captured.body.html).toBe(
        "<p>New message</p>" +
          "<p><strong>From:</strong> visitor@example.com</p>" +
          "<p><strong>Message:</strong></p><p>Hello</p>",
      );
      expect(captured.body.text).toBe(
        "New message\n\nFrom: visitor@example.com\n\nMessage:\nHello",
      );
    });

    it("distinguishes a refusal from a missing or uncertain answer", async () => {
      expect(await deliverWith(299)).toBe("sent");
      expect(await deliverWith(300)).toBe("unknown");
      expect(await deliverWith(400)).toBe("failed");
      expect(await deliverWith(408)).toBe("unknown");
      expect(await deliverWith(499)).toBe("failed");
      expect(await deliverWith(500)).toBe("unknown");
      sandbox.stubFetch(new TypeError("Connection lost"));
      expect(await deliverMessage(config, opts())).toBe("unknown");
      expect(sandbox.fetchStub?.calls).toHaveLength(1);
    });

    it("keeps a provider acceptance when the reply body breaks", async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.error(new TypeError("Connection lost"));
        },
      });
      sandbox.stubFetch(() =>
        Promise.resolve(new Response(body, { status: 202 })),
      );
      expect(await deliverMessage(config, opts())).toBe("sent");
      expect(sandbox.fetchStub?.calls).toHaveLength(1);
    });
  });
});
