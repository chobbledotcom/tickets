/** The steps that the tests of hidden answers share: a parent books three
 * places on disco A and types a name for each, and the owner then changes
 * the quantity on the attendee's Edit tab, and deletes the hidden answers. */

import { requireValue } from "#shared/required-value.ts";
import {
  attendeeIds,
  book,
  type Discos,
  openDiscos,
  textOf,
  ticketNames,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";

/** The words of the warning about hidden answers. */
export const hidden = (count: number) =>
  `${count === 1 ? "1 answer is for an item that is" : `${count} answers are for items that are`} no longer in the order. Raise the quantity to show them again, or delete them.`;

/** Words that any warning about hidden answers holds. */
export const HIDDEN = "no longer in the order. Raise the quantity";

export type Shop = Discos & { readonly question: number };

/** The booking of a shop's only parent on disco A. */
export const withBooking = async (
  shop: Shop,
): Promise<Shop & { id: number }> => {
  const [id] = await attendeeIds(shop.api, shop.discoA);
  return { ...shop, id: requireValue(id, "Disco A has no booking") };
};

/** A parent books three places on disco A, and types a name for each. */
export const bookedThree = async (): Promise<Shop & { id: number }> => {
  const shop = await withPupilName(await openDiscos(), undefined, "quantity");
  await book(shop, [3, 0], ticketNames(shop, ["Ava", "Amy", "Abe"]));
  return withBooking(shop);
};

/** The owner sets the quantity of the booking's only line. */
export const setQuantity = (shop: Shop & { id: number }, quantity: number) =>
  shop.owner.submit(
    `/admin/attendees/${shop.id}/edit`,
    { qty0: String(quantity) },
    `/admin/attendees/${shop.id}`,
  );

/** The text of one tab of the attendee page. */
export const tabText = async (shop: Shop & { id: number }, tab = "") =>
  textOf((await shop.owner.get(`/admin/attendees/${shop.id}${tab}`)).html);

export const deletePath = (id: number) =>
  `/admin/attendees/${id}/delete-hidden-answers`;

/** The owner confirms the delete page. `answerIds` replaces the answers that
 * the page offers, as a page opened earlier sends them. */
export const confirmDelete = (
  shop: Shop & { id: number },
  answerIds?: string,
) =>
  shop.owner.submit(deletePath(shop.id), {
    confirmIdentifier: "PTA Parent",
    ...(answerIds === undefined ? {} : { answer_ids: answerIds }),
  });
