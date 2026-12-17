/**
 * Opens the Manage check-ins modal and translates its absolute checked-in
 * counts into the delta the existing check-in route takes.
 */

import { clickDelegate, cloneContent } from "#src/ui/client/dom.ts";
import {
  allowAdminModalLeave,
  closeAdminModal,
  openAdminModal,
} from "./modal.ts";

const TEMPLATE_ID = "attendee-checkins-template";
const TRIGGER_SELECTOR = "[data-attendee-checkins]";

const syncSaveDisabled = (
  select: HTMLSelectElement,
  submit: HTMLButtonElement | null,
  current: number,
): void => {
  if (submit === null) return;
  submit.toggleAttribute("disabled", Number(select.value) === current);
};

const wireForm = (form: HTMLFormElement, modalKey: string): void => {
  const select = form.elements.namedItem("checkedIn");
  const direction = form.elements.namedItem("checkIn");
  const quantity = form.elements.namedItem("quantity");
  if (
    !(select instanceof HTMLSelectElement) ||
    !(direction instanceof HTMLInputElement) ||
    !(quantity instanceof HTMLInputElement)
  ) {
    return;
  }
  const current = Number(form.dataset.checkedIn);
  if (!Number.isFinite(current)) return;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  const sync = () => syncSaveDisabled(select, submit, current);
  sync();
  select.addEventListener("change", sync);
  form.addEventListener("submit", (event) => {
    const next = Number(select.value);
    if (!Number.isFinite(next)) return;
    const delta = next - current;
    if (delta === 0) {
      event.preventDefault();
      closeAdminModal(modalKey);
      return;
    }
    direction.setAttribute("value", String(delta > 0));
    quantity.setAttribute("value", String(Math.abs(delta)));
    allowAdminModalLeave();
  });
};

const openCheckins = (trigger: HTMLElement): void => {
  const template = document.getElementById(TEMPLATE_ID);
  if (!(template instanceof HTMLTemplateElement)) return;
  const first = template.content.firstElementChild;
  if (!(first instanceof HTMLElement)) return;
  const clone = cloneContent(first);
  const key = `attendee-checkins:${trigger.dataset.attendeeCheckins ?? ""}`;
  const title =
    trigger.dataset.attendeeCheckinsTitle ?? trigger.textContent ?? "";
  const content = openAdminModal({ collapsedTitle: title, key, title }, clone);
  const forms = content.querySelectorAll<HTMLFormElement>(
    "form[data-checkin-form]",
  );
  for (const form of Array.from(forms)) wireForm(form, key);
};

export const initAttendeeCheckins = clickDelegate<HTMLElement>(
  TRIGGER_SELECTOR,
  openCheckins,
);
