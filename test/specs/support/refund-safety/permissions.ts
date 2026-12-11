/** Browser journeys that prove manager accounts cannot use owner money forms. */

import { expect } from "@std/expect";
import { handleRequest } from "#routes";
import { sessionCookie } from "#test/specs/support/evidence.ts";
import { choicesForQuestion } from "#test/specs/support/form-controls/reading.ts";
import { managerBrowser } from "#test/specs/support/staff-accounts.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import {
  appendFormValue,
  selectedEntries,
  submittersOf,
} from "#test-utils/test-browser/pressing.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";
import { openListedRefundCase, openOwnerAction } from "./journeys.ts";
import {
  refundSafety,
  type SavedOwnerForm,
  type SavedOwnerFormKind,
  safetyBooking,
} from "./state.ts";

type ActOnSavedOwnerForm = (
  world: TicketsWorld,
  manager: string,
  kind: SavedOwnerFormKind,
) => Promise<void>;

const savedForm = (
  world: TicketsWorld,
  kind: SavedOwnerFormKind,
): SavedOwnerForm => {
  const saved = refundSafety(world).savedOwnerForms.get(kind);
  if (saved === undefined) {
    throw new Error(`The owner has not saved a ${kind} form`);
  }
  return saved;
};

const keepSavedForm = (
  world: TicketsWorld,
  kind: SavedOwnerFormKind,
  form: SavedOwnerForm,
): void => {
  refundSafety(world).savedOwnerForms.set(kind, form);
};

const hiddenValue = (form: HTMLFormElement, name: string): string => {
  const value = extractFormEntries(form).find(([field]) => field === name)?.[1];
  if (value === undefined || value === "") {
    throw new Error(`The form omitted ${name}`);
  }
  return value;
};

const ACTION_LINK = {
  "provider-recovery": "Open Refund recovery",
  refund: "Refund",
  review: "Mark payment reviewed",
} as const satisfies Record<SavedOwnerFormKind, string>;

type SimpleOwnerForm = Exclude<SavedOwnerFormKind, "provider-recovery">;

const SIMPLE_FORM_BUTTON = {
  refund: "Refund Customer",
  review: "Mark payment reviewed",
} as const satisfies Record<SimpleOwnerForm, string>;

const recoveryChoice = (form: HTMLFormElement): string => {
  const hidden = extractFormEntries(form).find(
    ([name]) => name === "choice",
  )?.[1];
  if (hidden !== undefined && hidden !== "") return hidden;
  const offered = choicesForQuestion(form, "choice");
  if (offered.length === 0) {
    throw new Error("The refund recovery form offered no choice");
  }
  return offered[0]!;
};

const recoveryFormOn = (browser: TestBrowser) => {
  const forms = [...pageRoot(browser.page).querySelectorAll("form")].filter(
    (form) =>
      form.getAttribute("action") === browser.currentUrl &&
      extractFormEntries(form).some(([name]) => name === "revision"),
  );
  if (forms.length !== 1) {
    throw new Error("The refund recovery page did not have one recovery form");
  }
  const selected = browser.selectFormAt(browser.currentUrl);
  expect(selected.form).toBe(forms[0]);
  expect(submittersOf(selected.form).length).toBe(1);
  return {
    selected,
    values: {
      choice: recoveryChoice(selected.form),
      revision: hiddenValue(selected.form, "revision"),
    },
  };
};

/** Save the exact owner-rendered form and address a copied submission uses. */
export const saveOwnerMoneyForm = async (
  world: TicketsWorld,
  who: string,
  kind: SavedOwnerFormKind,
): Promise<SavedOwnerForm> => {
  const browser = await openOwnerAction(world, who, ACTION_LINK[kind]);
  if (kind === "provider-recovery") {
    await openListedRefundCase(browser);
  }
  const details =
    kind === "provider-recovery"
      ? recoveryFormOn(browser)
      : {
          selected: browser.selectForm(SIMPLE_FORM_BUTTON[kind], [
            "confirmIdentifier",
          ]),
          values: { confirmIdentifier: who },
        };
  const saved: SavedOwnerForm = {
    attendeeId: safetyBooking(world, who).attendeeId,
    selected: details.selected,
    values: details.values,
  };
  expect(saved.selected.action).toBe(browser.currentUrl);
  expect(saved.selected.method).toBe("post");
  keepSavedForm(world, kind, saved);
  return saved;
};

/** The status one saved owner address answers through the manager's browser. */
const managerReadsAddress = async (
  world: TicketsWorld,
  manager: string,
  address: string,
): Promise<void> => {
  const answer = await managerBrowser(world, manager).statusOf(address);
  refundSafety(world).managerAnswer = answer;
};

/** Ask for the copied owner address through the manager's signed-in browser. */
export const managerOpensSavedOwnerAddress: ActOnSavedOwnerForm = (
  world,
  manager,
  kind,
) =>
  managerReadsAddress(world, manager, savedForm(world, kind).selected.action);

/** Submit a copied owner form with the manager's real session.
 *
 * Every destination, successful control, button value and typed value comes
 * from the served owner form. Only the browser cookie changes, exactly as it
 * would when somebody copied the page into another signed-in window. */
export const managerSubmitsSavedOwnerForm: ActOnSavedOwnerForm = async (
  world,
  manager,
  kind,
) => {
  const saved = savedForm(world, kind);
  const rendered = saved.selected;
  const body = new URLSearchParams(selectedEntries(rendered));
  for (const [name, value] of Object.entries(saved.values)) {
    appendFormValue(body, name, value, rendered.form);
  }
  const browser = managerBrowser(world, manager);
  await browser.visit(`/admin/attendees/${saved.attendeeId}/actions`);
  await browser.clickLink("Edit");
  const managerForm = browser.selectForm("Save Customer", ["csrfToken"]);
  body.set("csrfToken", hiddenValue(managerForm.form, "csrfToken"));
  const response = await handleRequest(
    new Request(`http://localhost${rendered.action}`, {
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: sessionCookie(browser),
        host: "localhost",
      },
      method: "POST",
    }),
  );
  refundSafety(world).managerAnswer = response.status;
};

/** Every attendee action button rendered to this manager opens for them. */
export const expectManagerActionsOpen = async (
  world: TicketsWorld,
  manager: string,
  who: string,
): Promise<void> => {
  const browser = managerBrowser(world, manager);
  const attendeeId = safetyBooking(world, who).attendeeId;
  const actionLinks = browser.links
    .filter(
      ({ href }) =>
        href.startsWith(`/admin/attendees/${attendeeId}/`) ||
        href.includes(`attendee=${attendeeId}`),
    )
    .filter(({ href }) => !href.endsWith("/actions"));
  expect(actionLinks.length).toBeGreaterThan(0);
  const answers = await Promise.all(
    actionLinks.map(({ href }) => browser.statusOf(href)),
  );
  expect(answers).toEqual(answers.map(() => 200));
};
