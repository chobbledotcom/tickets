/** The decimal places one currency uses, from the platform locale data. */
export const minorUnits = (amount: number, currency: string): number => {
  const places = Number(
    new Intl.NumberFormat("en", {
      currency,
      style: "currency",
    }).resolvedOptions().minimumFractionDigits,
  );
  return Math.round(amount * 10 ** places);
};
