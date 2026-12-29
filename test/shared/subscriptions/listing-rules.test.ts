import { expect } from "@std/expect";
import { beforeEach, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { recurringPlanError } from "#features/subscriptions/listing-rules.ts";
import { t } from "#i18n";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { inputFor } from "#test/shared/listings-actions/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupStripe } from "#test-utils/settings.ts";

const withPlan = (overrides: Partial<ListingInput>): string | null =>
  recurringPlanError(inputFor({ unitPrice: 1000, ...overrides }));

const MONTHLY = { recurringInterval: "month", recurringPrice: 500 } as const;

describeWithEnv("recurring plan rule", { db: true }, () => {
  beforeEach(() => setupStripe());

  it("lets an ordinary ticket through", () => {
    expect(recurringPlanError(inputFor({}))).toBeNull();
    expect(withPlan({ recurringInterval: "", recurringPrice: 0 })).toBeNull();
  });

  it("lets a priced plan with a frequency through", () => {
    expect(withPlan(MONTHLY)).toBeNull();
  });

  it("asks for a price when only the frequency is set", () => {
    expect(withPlan({ recurringInterval: "week", recurringPrice: 0 })).toBe(
      t("error.recurring_price_required"),
    );
  });

  it("refuses a price that is not a whole amount above zero", () => {
    for (const recurringPrice of [-1, 2.5]) {
      expect(withPlan({ recurringInterval: "year", recurringPrice })).toBe(
        t("error.recurring_price_required"),
      );
    }
  });

  it("asks for a frequency when only the price is set", () => {
    expect(withPlan({ recurringInterval: "", recurringPrice: 500 })).toBe(
      t("error.recurring_interval_required"),
    );
    expect(withPlan({ recurringPrice: 500 })).toBe(
      t("error.recurring_interval_required"),
    );
  });

  it("needs a ticket price for the first payment", () => {
    expect(withPlan({ ...MONTHLY, unitPrice: 0 })).toBe(
      t("error.recurring_needs_ticket_price"),
    );
    expect(recurringPlanError(inputFor(MONTHLY))).toBe(
      t("error.recurring_needs_ticket_price"),
    );
  });

  it("needs Stripe to charge the plan", async () => {
    await settings.update.setPaymentProviderNone();
    expect(withPlan(MONTHLY)).toBe(t("error.recurring_needs_stripe"));
    expect(withPlan({ recurringInterval: "", recurringPrice: 0 })).toBeNull();
  });
});
