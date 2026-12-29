// effects: pure
/** Per-request holiday create and edit form derived from the holiday fields. */

import { fieldsForm } from "#templates/fields/record-fields.ts";
import { HOLIDAY_FIELDS } from "./fields.ts";

export const getHolidayForm = fieldsForm(HOLIDAY_FIELDS);
