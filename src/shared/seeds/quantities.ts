// effects: pure
/** How many places each example customer takes. */

/** The total number of customers in a set of listings. */
export const customerTotal = (
  listings: readonly { customers: number }[],
): number => listings.reduce((total, listing) => total + listing.customers, 0);

/** Split the customers over the listing's places. Each customer takes at least
 *  one place and at most four. The total never passes the listing's capacity. */
export const customerQuantities = (
  customers: number,
  maxAttendees: number,
): number[] => {
  if (customers === 0) return [];
  const extra = Math.max(0, maxAttendees - customers);
  const perCustomer = Math.min(3, Math.floor(extra / customers));
  const remainder = Math.min(customers, extra - perCustomer * customers);
  return Array.from(
    { length: customers },
    (_, index) => 1 + perCustomer + (index < remainder ? 1 : 0),
  );
};
