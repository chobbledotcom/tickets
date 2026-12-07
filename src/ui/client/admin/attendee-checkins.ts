/**
 * Opens the Manage check-ins modal and translates its absolute checked-in
 * counts into the delta the existing check-in route takes.
 */

import {
  allowAdminModalLeave,
  closeAdminModal,
  openAdminModal,
} from "./modal.ts";

const TEMPLATE_ID = "attendee-checkins-template";
const TRIGGER_SELECTOR = "[data-attendee-checkins]";

const wireForm = (form: HTMLFormElement, modalKey: string): void => {
  form.addEventListener("submit", (event) => {
    const select = form.querySelector<HTMLSelectElement>(
      'select[name="checkedIn"]',
    );
    const direction = form.querySelector<HTMLInputElement>(
      'input[name="checkIn"]',
    );
    const quantity = form.querySelector<HTMLInputElement>(
      'input[name="quantity"]',
    );
    if (select === null || direction === null || quantity === null) return;
    const current = Number(form.dataset.checkedIn);
    const next = Number(select.value);
    if (!Number.isFinite(current) || !Number.isFinite(next)) return;
    const delta = next - current;
    if (delta === 0) {
      event.preventDefault();
      closeAdminModal(modalKey);
      return;
    }
    direction.value = String(delta > 0);
    quantity.value = String(Math.abs(delta));
    allowAdminModalLeave();
  });
};

const openCheckins = (trigger: HTMLElement): void => {
  const template = document.getElementById(TEMPLATE_ID);
  if (!(template instanceof HTMLTemplateElement)) return;
  const clone = template.content.firstElementChild?.cloneNode(true);
  if (!(clone instanceof HTMLElement)) return;
  const key = `attendee-checkins:${trigger.dataset.attendeeCheckins ?? ""}`;
  const title =
    trigger.dataset.attendeeCheckinsTitle ?? trigger.textContent ?? "";
  const content = openAdminModal({ collapsedTitle: title, key, title }, clone);
  const forms = content.querySelectorAll<HTMLFormElement>(
    "form[data-checkin-form]",
  );
  for (const form of Array.from(forms)) wireForm(form, key);
};

export const initAttendeeCheckins = (): void => {
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const trigger = target.closest<HTMLElement>(TRIGGER_SELECTOR);
    if (trigger === null) return;
    event.preventDefault();
    openCheckins(trigger);
  });
};
