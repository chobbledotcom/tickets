import type {
  AttendeeFormLine,
  ParsedAttendeeForm,
} from "#features/attendees/form-model.ts";
import { FormParams } from "#shared/forms/data.ts";
import { attendeeFormLine } from "#test/features/attendees/form-factories.ts";

export const makeForm = (data: Record<string, string>): FormParams =>
  new FormParams(new URLSearchParams(data));

export const line = (
  overrides: Partial<AttendeeFormLine> = {},
): AttendeeFormLine => attendeeFormLine({ quantity: 1, ...overrides });

export const parsedBase = (
  overrides: Partial<ParsedAttendeeForm> = {},
): ParsedAttendeeForm => ({
  address: "",
  dayCount: 1,
  email: "",
  lines: [],
  name: "Test",
  phone: "",
  returnUrl: "",
  special_instructions: "",
  startDate: "",
  statusId: null,
  ...overrides,
});
