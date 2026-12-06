/** Business email setting writer. */

import { settings } from "#db/settings.ts";
import { parseEmail } from "#shared/validation/email.ts";

/**
 * Update the business email in the database.
 * Pass an empty string to clear the business email.
 */
export async function updateBusinessEmail(email: string): Promise<void> {
  if (email.trim() === "") {
    await settings.update.businessEmail("");
    return;
  }

  const parsed = parseEmail(email);

  if (!parsed) {
    throw new Error("Invalid business email format");
  }

  await settings.update.businessEmail(parsed);
}
