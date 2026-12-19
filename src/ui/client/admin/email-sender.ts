// effects: pure
/// <reference lib="dom" />
import { acceptsSender } from "#shared/email-providers.ts";
import { requiredAttribute, requiredChild } from "#src/ui/client/dom.ts";

/** Refuse a bad sender before a redirect discards the new API key. */
export const initEmailSender = (): void => {
  const form = document.getElementById("settings-email");
  if (!form) return;
  const provider = requiredChild<HTMLSelectElement>(
    form,
    'select[name="emailProvider"]',
  );
  const sender = requiredChild<HTMLInputElement>(
    form,
    'input[name="emailFromAddress"]',
  );
  const message = requiredAttribute(
    requiredChild(form, "[data-sender-error]"),
    "data-sender-error",
  );
  const check = () =>
    sender.setCustomValidity(
      acceptsSender(provider.value, sender.value) ? "" : message,
    );
  provider.addEventListener("change", check);
  sender.addEventListener("input", check);
  check();
};
