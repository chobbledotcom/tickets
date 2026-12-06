// effects: pure
/** Pure availability check for the public contact form. */

import { settingsRead as settings } from "#db/settings/read.ts";

/**
 * Whether the public contact form is active and accepts submissions.
 * Botpoison is optional.
 */
export const isContactFormActive = (): boolean =>
  settings.contactFormEnabled && settings.businessEmail !== "";
