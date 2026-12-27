/**
 * Save the run sheet's Liquid templates from advanced settings.
 *
 * The route reads both boxes before it writes anything. A template the site
 * cannot read breaks the run sheet on every later load. The route refuses it
 * while the owner looks at the box. A blank box puts the built-in wording
 * back.
 */

import { settings } from "#db/settings.ts";
import type {
  SettingsFormSaver,
  SettingsFormValues,
} from "#features/admin/settings/form-handler.ts";
import { validateEditableTemplate } from "#shared/editable-template.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";

type RunSheetTemplates = SettingsFormValues<
  typeof SETTINGS_FORMS.logisticsRunSheet
>;

/** Why a box cannot be kept, or null when the site can read it. `box` is the
 * name a person reads, so the refusal points at the box to fix. */
const refusal = (box: string, template: string): string | null => {
  if (template === "") return null;
  const error = validateEditableTemplate(template);
  return error === null
    ? null
    : `Invalid template syntax in the ${box}: ${error}`;
};

const validateRunSheetTemplates = ({
  body,
  heading,
}: RunSheetTemplates): string | null => {
  const bodyRefusal = refusal("day body", body);
  return bodyRefusal === null ? refusal("day heading", heading) : bodyRefusal;
};

/** Save handler for POST /admin/settings/logistics-run-sheet. */
export const logisticsRunSheetSaver: SettingsFormSaver<RunSheetTemplates> = {
  save: async ({ body, heading }) => {
    await Promise.all([
      settings.update.logisticsRunSheetBody(body),
      settings.update.logisticsRunSheetHeading(heading),
    ]);
  },
  validate: validateRunSheetTemplates,
};
