// effects: pure
/** Pure availability check for the public contact form. */

import { settingsRead } from "#db/settings/read.ts";

/**
 * Whether the public contact form is active and accepts submissions.
 * Botpoison is optional.
 */
export const isContactFormActive = (): boolean =>
  settingsRead.contactFormEnabled && settingsRead.businessEmail !== "";
