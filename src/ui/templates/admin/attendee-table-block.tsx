// effects: pure
import type { Child } from "#jsx/jsx-runtime.ts";
import { AttendeeTable } from "#templates/attendee-table/component.tsx";
import type { AttendeeTableOptions } from "#templates/attendee-table/types.ts";

export const AttendeeTableBlock = ({
  actions,
  options,
}: {
  actions?: Child;
  options: AttendeeTableOptions;
}): JSX.Element => (
  <>
    {AttendeeTable(options)}
    {actions && <div class="table-actions">{actions}</div>}
  </>
);
