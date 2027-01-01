import type { AvailabilityRow } from "#features/calendar/availability-checker.tsx";
import {
  adminCalendarPage,
  type CalendarAttendeeRow,
} from "#features/calendar/templates.tsx";
import type { AgentFilter } from "#features/logistics/filter.ts";
import type { DatePickerDate } from "#templates/date-picker.tsx";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { shownLineBookings } from "#test-utils/attendees/pair-bookings.ts";
import { testAttendee } from "#test-utils/factories.ts";
import type { LogisticsAgent } from "#types";

export const calendarAttendee = (
  overrides: Partial<CalendarAttendeeRow> = {},
): CalendarAttendeeRow => ({
  ...testAttendee(),
  date: "2026-03-15",
  listingDate: "",
  listingId: 1,
  listingLocation: "",
  listingName: "Daily Listing",
  ...overrides,
});

export const calendarDate = (
  label: string,
  value: string,
  selectable = true,
): DatePickerDate => ({ label, selectable, value });

export const calendarHtml = (
  overrides: {
    attendees?: CalendarAttendeeRow[];
    dateFilter?: string | null;
    availableDates?: DatePickerDate[];
    today?: string;
    viewMonth?: string | null;
    availabilityRows?: AvailabilityRow[];
    agents?: LogisticsAgent[];
    agentFilter?: AgentFilter;
  } = {},
): string =>
  withOwnerRole(() =>
    adminCalendarPage(
      overrides.attendees ?? [],
      shownLineBookings(overrides.attendees ?? []),
      overrides.dateFilter ?? null,
      overrides.availableDates ?? [],
      overrides.today ?? "2026-03-10",
      overrides.viewMonth ?? null,
      undefined,
      undefined,
      false,
      overrides.availabilityRows ?? [],
      overrides.agents ?? [],
      overrides.agentFilter ?? "all",
    ),
  );
