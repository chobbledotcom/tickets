// effects: pure

/** A rejected address can contain a password or a token, even before URL validation. */
export const safeSmsServerDraft = (value: string): string =>
  /[@?#]/.test(value) ? "" : value;
