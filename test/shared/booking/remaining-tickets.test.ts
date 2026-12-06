import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { remainingTickets } from "#booking/remaining-tickets.ts";

describe("booking > remaining tickets", () => {
  it("a fresh line owes its whole quantity", () => {
    expect(remainingTickets({ checked_in: 0, quantity: 3 })).toBe(3);
  });

  it("a partly admitted line owes what it still holds back", () => {
    expect(remainingTickets({ checked_in: 2, quantity: 5 })).toBe(3);
  });

  it("a fully admitted line owes nothing", () => {
    expect(remainingTickets({ checked_in: 4, quantity: 4 })).toBe(0);
  });
});
