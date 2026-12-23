import { describe } from "@std/testing/bdd";
import { isContactChannel } from "#shared/contact-channel.ts";
import { checkBothArms } from "#test-utils/picklist-guard.ts";

describe("ContactChannel picklist", () => {
  checkBothArms(
    isContactChannel,
    ["email", "sms"],
    ["", "Email", "phone", "whatsapp", "sms ", "push"],
  );
});
