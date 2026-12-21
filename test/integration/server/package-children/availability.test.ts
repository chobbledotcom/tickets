import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { bookingError } from "#booking/form.ts";
import { updateListing } from "#db/listings/records.ts";
import { handleRequest } from "#routes";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { submitPackageBooking } from "#test-utils/packages.ts";
import { mockRequest } from "#test-utils/request.ts";
import {
  bookingRows,
  capAddonsAtThree,
  makePackageFree,
  packageWithChild,
} from "./helpers.ts";

describeWithEnv("package child availability", { db: true }, () => {
  it("the package page renders the member's child selectors", async () => {
    const { child, childB, group, parent } = await packageWithChild(
      "Kit",
      "kit-child-pkg",
    );
    const body = await (
      await handleRequest(mockRequest(`/ticket/${group.slug}`))
    ).text();
    expectIncludesAll(body, [
      `name="childQty${parent.id}_${child.id}"`,
      `name="childQty${parent.id}_${childB.id}"`,
      "Kit Addon",
      `name="packageQuantity${group.id}"`,
      `data-parent-id="${parent.id}"`,
    ]);
    expect(body).toMatch(
      new RegExp(`data-package-members="[^"]*${parent.id}:1`),
    );
  });

  it("the package selector is capped by a member's child capacity", async () => {
    const { child, childB, group } = await packageWithChild(
      "Capped",
      "capped-child-pkg",
    );
    await capAddonsAtThree(child.id, childB.id);

    const body = await (
      await handleRequest(mockRequest(`/ticket/${group.slug}`))
    ).text();
    assertStringIncludes(body, '<option value="3">3</option>');
    assert(!body.includes('<option value="4">4</option>'));
  });

  it("a crafted POST above the bundle ceiling refuses and books nothing", async () => {
    const { child, childB, group, other, parent } = await packageWithChild(
      "Clamp",
      "clamp-pkg",
    );
    await capAddonsAtThree(child.id, childB.id);
    await makePackageFree(
      group.id,
      [parent.id, other.id],
      [child.id, childB.id],
    );

    const submit = await submitPackageBooking(group.slug, {
      [`childQty${parent.id}_${child.id}`]: "2",
      [`childQty${parent.id}_${childB.id}`]: "1",
      email: "clamp@test.com",
      name: "Clamp Buyer",
      [`packageQuantity${group.id}`]: "9",
    });
    await expectFormError(submit, bookingError.packageMaximum("Clamp", 3));

    // A refusal books nothing, not a clamped count.
    expect((await bookingRows(parent.id)).length).toBe(0);
    expect((await bookingRows(other.id)).length).toBe(0);
  });

  it("a package whose required add-ons are exhausted is gated off entirely", async () => {
    const { child, childB, group } = await packageWithChild(
      "Gone Addons",
      "gone-addons-pkg",
    );
    const { attendeesApi } = await import("#db/attendees/api.ts");
    for (const childListing of [child, childB]) {
      await updateListing(childListing.id, {
        maxAttendees: 1,
        maxQuantity: 1,
      });
      const fill = await attendeesApi.createAttendeeAtomic({
        bookings: [
          {
            date: null,
            listingId: childListing.id,
            quantity: 1,
          },
        ],
        email: "filler@test.com",
        name: "Filler",
      });
      if (!fill.success) throw new Error("fill booking failed");
    }

    const page = await handleRequest(mockRequest(`/ticket/${group.slug}`));
    await page.body?.cancel();
    expect(page.status).toBe(404);
  });

  it("/calculate prices member lines × package count and the child mix exactly once", async () => {
    const { postCalculate } = await import("#test-utils/parents.ts");
    const { child, childB, group, parent } = await packageWithChild(
      "Priced Kit",
      "priced-kit-pkg",
    );
    const fragment = await postCalculate(group.slug, {
      [`childQty${parent.id}_${child.id}`]: "1",
      [`childQty${parent.id}_${childB.id}`]: "1",
      [`packageQuantity${group.id}`]: "2",
    });
    assertStringIncludes(fragment, "£37");
  });
});
