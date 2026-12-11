/**
 * What the attendee-status form accepts, and what each refusal says.
 *
 * A status can be the one new public bookings get, the one a paid booking
 * gets, or a reservation that takes a deposit. The last two are opposites, so
 * a status cannot be both.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeStatuses } from "#db/attendee-statuses.ts";
import { t } from "#i18n";
import { RESERVATION_AMOUNT_HINT } from "#shared/reservation-amount.ts";
import { inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost } from "#test-utils/session.ts";

const PATH = "/admin/settings/statuses";

const create = (fields: Record<string, string>) => adminFormPost(PATH, fields);

const storedByName = async (name: string) =>
  (await attendeeStatuses.getAll()).find((one) => one.name === name);

describeWithEnv("what a new status may say", { db: true }, () => {
  it("takes a plain name and stores it as neither default", async () => {
    await create({ name: "Plain" });

    expect(await storedByName("Plain")).toMatchObject({
      isPaidDefault: false,
      isPublicDefault: false,
      isReservation: false,
      reservationAmount: "0",
    });
  });

  it("stores the two defaults when the operator ticks them", async () => {
    await create({
      isPaidDefault: "1",
      isPublicDefault: "1",
      name: "Both Defaults",
    });

    expect(await storedByName("Both Defaults")).toMatchObject({
      isPaidDefault: true,
      isPublicDefault: true,
    });
  });

  it("stores a reservation's deposit", async () => {
    await create({
      isReservation: "1",
      name: "Deposit",
      reservationAmount: "10%",
    });

    expect(await storedByName("Deposit")).toMatchObject({
      isReservation: true,
      reservationAmount: "10%",
    });
  });

  it("ignores a deposit typed on a status that takes none", async () => {
    await create({ name: "Not A Reservation", reservationAmount: "25" });

    expect(await storedByName("Not A Reservation")).toMatchObject({
      isReservation: false,
      reservationAmount: "0",
    });
  });
});

describeWithEnv("what a new status may not say", { db: true }, () => {
  const expectRefused = async (
    fields: Record<string, string>,
    reason: string,
  ): Promise<void> => {
    const before = (await attendeeStatuses.getAll()).length;
    const { response } = await create(fields);
    const html = await response.text();

    expect(response.status).toBe(400);
    assertStringIncludes(html, reason);
    if (fields.name !== "") {
      expect(inputNamed(html, "name")).toContain(`value="${fields.name}"`);
    }
    expect((await attendeeStatuses.getAll()).length).toBe(before);
  };

  it("refuses one with no name", () =>
    expectRefused({ name: "" }, "Please enter a name"));

  it("refuses one that is both a reservation and the paid default", () =>
    expectRefused(
      { isPaidDefault: "1", isReservation: "1", name: "Contradiction" },
      t("statuses.error_paid_default_reservation"),
    ));

  it("refuses a deposit it cannot read", () =>
    expectRefused(
      { isReservation: "1", name: "Vague", reservationAmount: "some" },
      RESERVATION_AMOUNT_HINT,
    ));

  it("keeps the submitted values when it refuses", async () => {
    const { response } = await create({
      isPaidDefault: "1",
      isReservation: "1",
      name: "Kept Contradiction",
    });
    const html = await response.text();

    expect(response.status).toBe(400);
    expect(inputNamed(html, "name")).toContain('value="Kept Contradiction"');
    expect(inputNamed(html, "isPaidDefault")).toContain("checked");
    expect(inputNamed(html, "isReservation")).toContain("checked");
  });
});

describeWithEnv("clearing a default", { db: true }, () => {
  /** The status a fresh site starts with, which holds both defaults. */
  const theOnlyStatus = async () => (await attendeeStatuses.getAll())[0]!;

  /** Save the only status with one default ticked, dropping the other. The
   * form comes straight back at 400 with the reason on it. */
  const dropOneDefault = async (keep: string): Promise<string> => {
    const status = await theOnlyStatus();
    const { response } = await adminFormPost(`${PATH}/${status.id}/edit`, {
      [keep]: "1",
      name: status.name,
    });

    expect(response.status).toBe(400);
    return await response.text();
  };

  it("refuses to leave the site with no public default", async () => {
    assertStringIncludes(
      await dropOneDefault("isPaidDefault"),
      "Choose another public default before clearing this one",
    );
  });

  it("refuses to leave the site with no paid default", async () => {
    assertStringIncludes(
      await dropOneDefault("isPublicDefault"),
      "Choose another paid default before clearing this one",
    );
  });
});
