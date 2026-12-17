import { SERVICING_PATH } from "#test/blackbox/servicing/cost-forms.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import { fillSelectedAndSend } from "#test/specs/support/form-controls.ts";
import { servicePage } from "#test/specs/support/service-work.ts";
import {
  keepWhatTheyWereTold,
  requiredWorldValue,
  type TicketsWorld,
  whatTheyWereTold,
} from "#test/specs/support/world.ts";
import { selectForm } from "#test-utils/test-browser/pressing.ts";

export const eventPath = (world: TicketsWorld): string =>
  `${SERVICING_PATH}/${requiredWorldValue(world.servicingEventId, "service event id")}`;

export const heldListingId = (world: TicketsWorld): number =>
  requiredWorldValue(world.holdListingId, "hold listing id");

const FIRST_TAB = "First service event tab";

/** Both tabs share the session, but each sends the form that it first received. */
export const openSecondTab = (world: TicketsWorld, path = eventPath(world)) => {
  keepWhatTheyWereTold(world, FIRST_TAB, scenarioBrowser(world).currentHtml);
  return servicePage(world, path);
};

export const firstTabForm = (world: TicketsWorld, button: string) =>
  selectForm(whatTheyWereTold(world, FIRST_TAB), button);

export const sendFirstTab = (
  world: TicketsWorld,
  button: string,
  fields: Record<string, string>,
): Promise<void> =>
  fillSelectedAndSend(
    scenarioBrowser(world),
    firstTabForm(world, button),
    fields,
  );
