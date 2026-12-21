import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import type { App } from "#test/blackbox/driver.ts";
import { recordRows } from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { redirectOf } from "#test/blackbox/settings.ts";
import {
  addItem,
  itemBody,
  link,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import {
  findLinkByText,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

export const unitBooking = async () => {
  const room = await stockRoom();
  const { api, listing } = room;
  const unit = await addItem(api, itemBody(room));
  await link(api, listing.id, unit, 1);
  const id = await addBooking(api, listing, { name: "Ali Khan" });
  return { ...room, id, unit };
};

export const RESULTS = "[data-stock-availability]";

export const stockRoot = (page: Parameters<typeof pageRoot>[0]) => {
  const root = pageRoot(page);
  expect(
    root.querySelector('.entity-tabs [aria-current="page"]')?.textContent,
  ).toBe("Stock");
  return root;
};

export const stockBooking = async (app: App, attendee: number, label = "") => {
  const base = `/admin/attendees/${attendee}/stock`;
  const root = stockRoot(await app.get(base));
  expect(root.querySelector(RESULTS)).toBeNull();
  const sections = root.querySelectorAll("section[data-booking-id]");
  const section = requireValue(
    [...sections].find((part) => pageText(part).includes(label)),
    `No booking for ${label}`,
  );
  const booking = requireValue(section.getAttribute("data-booking-id"), label);
  return { base, booking, section };
};

export const checkLink = async (app: App, attendee: number, label = "") => {
  const { base, booking, section } = await stockBooking(app, attendee, label);
  const path = `${base}?booking=${booking}`;
  expect(findLinkByText(section, "Check availability")?.href).toBe(path);
  return { base, booking, path };
};

export const results = async (app: App, path: string) => {
  const page = await app.get(path);
  expect(page.status).toBe(200);
  const root = stockRoot(page);
  expect(root.querySelectorAll(RESULTS)).toHaveLength(1);
  const booking = new URL(path, "http://localhost").searchParams.get("booking");
  const selector = `section[data-booking-id="${booking}"] ${RESULTS}`;
  return pageRegion(root, selector, "availability for the selected booking");
};

/** Separate the labels and buttons in the same cell. */
export const offerRows = (panel: Element) =>
  recordRows(panel).map(({ cells }) => cells.map(pageText));

export interface ReservationForm {
  fields: Record<string, string>;
  path: string;
}

const itemForm = (
  scope: Element,
  sku: string,
  button: string,
  path: string,
): ReservationForm => {
  const { row } = requireValue(
    recordRows(scope).find(
      ({ cells, row }) =>
        cells[1]?.textContent === sku && pageText(row).includes(button),
    ),
    `No ${button} for ${sku}`,
  );
  const form = selectForm(row, button);
  expect([form.method, form.action]).toEqual(["post", path]);
  return { fields: Object.fromEntries(selectedEntries(form)), path };
};

export const reserveForm = async (
  app: App,
  attendee: number,
  sku: string,
  label = "",
) => {
  const { base, path } = await checkLink(app, attendee, label);
  const panel = await results(app, `${path}&sku=${encodeURIComponent(sku)}`);
  return itemForm(panel, sku, "Reserve", base);
};

export const cancelForm = async (
  app: App,
  attendee: number,
  sku: string,
  label = "",
) => {
  const { base, section } = await stockBooking(app, attendee, label);
  return itemForm(section, sku, "Cancel reservation", base);
};

const sendForm =
  (read: typeof reserveForm) =>
  async (app: App, attendee: number, sku: string, label = "") => {
    const { fields, path } = await read(app, attendee, sku, label);
    const location = redirectOf(await app.postRaw(path, fields));
    expect(new URL(location, "http://localhost").pathname).toBe(path);
  };

export const reserve = sendForm(reserveForm);
export const cancelReservation = sendForm(cancelForm);
