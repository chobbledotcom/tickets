import { assert, assertStringIncludes } from "@std/assert";
import { parse } from "@std/csv";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  type CsvListingInfo,
  csvDateRange,
  generateAttendeesCsv,
} from "#features/admin/attendees-csv.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import {
  expectIncludesAll,
  expectTestAttendeeCsvColumns,
} from "#test-utils/assertions.ts";
import { testAttendee } from "#test-utils/factories.ts";
import type { Attendee } from "#types";

describe("generateAttendeesCsv", () => {
  beforeAll(setupAdminPageTest);

  it("generates CSV header for empty attendees", () => {
    const csv = generateAttendeesCsv([]);
    expect(csv).toBe(
      "Name,Email,Phone,Address,Special Instructions,Quantity,Ordered,Price Paid,Transaction ID,Checked In,Order Token,Order URL",
    );
  });

  it("generates CSV with attendee data", () => {
    const attendees = [
      testAttendee({ created: "2024-01-15T10:30:00Z", quantity: 2 }),
    ];
    const csv = generateAttendeesCsv(attendees);
    const lines = csv.split("\n");
    expect(lines[0]).toBe(
      "Name,Email,Phone,Address,Special Instructions,Quantity,Ordered,Price Paid,Transaction ID,Checked In,Order Token,Order URL",
    );
    expectTestAttendeeCsvColumns(lines[1], 2);
    assertStringIncludes(lines[1] ?? "", "2024-01-15T10:30:00.000Z");
  });

  it("blanks the ticket URL for a no-quantity row but keeps the token", () => {
    const real = testAttendee({ quantity: 1, ticket_token: "real-tok" });
    const ghost = testAttendee({ quantity: 0, ticket_token: "ghost-tok" });
    const lines = generateAttendeesCsv([real, ghost]).split("\n");
    // Real row carries a live /t URL; the ghost row's URL column is empty.
    assertStringIncludes(lines[1] ?? "", "/t/real-tok");
    assertStringIncludes(lines[2] ?? "", "ghost-tok");
    assert(!(lines[2] ?? "").includes("/t/ghost-tok"));
    expect(lines[2]!.endsWith("ghost-tok,")).toBe(true);
  });

  it("escapes values with commas", () => {
    const attendees = [testAttendee({ name: "Doe, John" })];
    const csv = generateAttendeesCsv(attendees);
    assertStringIncludes(csv, '"Doe, John"');
  });

  it("escapes values with quotes", () => {
    const attendees = [testAttendee({ name: 'John "JD" Doe' })];
    const csv = generateAttendeesCsv(attendees);
    assertStringIncludes(csv, '"John ""JD"" Doe"');
  });

  it("escapes values with newlines", () => {
    const attendees = [testAttendee({ name: "John\nDoe" })];
    const csv = generateAttendeesCsv(attendees);
    assertStringIncludes(csv, '"John\nDoe"');
  });

  it("generates multiple rows", () => {
    const attendees = [
      testAttendee(),
      testAttendee({
        created: "2024-01-16T11:00:00Z",
        email: "jane@example.com",
        id: 2,
        name: "Jane Smith",
        quantity: 3,
      }),
    ];
    const csv = generateAttendeesCsv(attendees);
    const lines = csv.split("\n");
    expect(lines).toHaveLength(3);
    assertStringIncludes(lines[1] ?? "", "John Doe");
    assertStringIncludes(lines[2] ?? "", "Jane Smith");
  });

  it("includes phone number in CSV output", () => {
    const attendees = [testAttendee({ phone: "+1 555 123 4567" })];
    const csv = generateAttendeesCsv(attendees);
    const lines = csv.split("\n");
    // The leading + would become a spreadsheet formula, so a quoted tab
    // keeps the value readable as text.
    assertStringIncludes(lines[1] ?? "", '"\t+1 555 123 4567"');
  });

  it("stops attacker-controlled attendee values from running as spreadsheet formulas", () => {
    const attendees = [
      testAttendee({
        address: '=HYPERLINK("http://evil.example","Free trips!")',
        email: "+44@example.com",
        name: "=SUM(A1:A2)",
        phone: "+1 555 123 4567",
        special_instructions: "=cmd|' /C calc'!A0",
      }),
    ];
    const row = generateAttendeesCsv(attendees).split("\n")[1]!;
    expectIncludesAll(row, [
      '"\t=SUM(A1:A2)"',
      '"\t+44@example.com"',
      '"\t+1 555 123 4567"',
      '"\t=HYPERLINK(""http://evil.example"",""Free trips!"")"',
      "\"\t=cmd|' /C calc'!A0\"",
    ]);
  });

  it("stops a value whose formula hides behind a line feed", () => {
    const attendees = [testAttendee({ name: "\n=SUM(A1:A2)" })];
    const csv = generateAttendeesCsv(attendees);
    assertStringIncludes(csv, '"\t\n=SUM(A1:A2)"');
  });

  it("includes empty phone column when phone not collected", () => {
    const attendees = [testAttendee()];
    const csv = generateAttendeesCsv(attendees);
    const lines = csv.split("\n");
    assertStringIncludes(lines[1] ?? "", "john@example.com,,,,1,");
  });

  it("generates CSV with price and transaction ID", () => {
    const attendees = [
      testAttendee({
        payment_id: "pi_abc123",
        price_paid: "2000",
        quantity: 2,
      }),
    ];
    const csv = generateAttendeesCsv(attendees);
    const lines = csv.split("\n");
    assertStringIncludes(lines[1] ?? "", "20.00");
    assertStringIncludes(lines[1] ?? "", "pi_abc123");
  });

  it("formats zero price and empty payment_id for free attendees", () => {
    const attendees = [testAttendee()];
    const csv = generateAttendeesCsv(attendees);
    const lines = csv.split("\n");
    assertStringIncludes(lines[1] ?? "", "0.00,,0,");
  });

  /** The first attendee's Checked In cell, read by its header so no other
   * number on the row can stand in for it. */
  const checkedInCell = (attendee: Partial<Attendee>): string => {
    const [header, row] = parse(generateAttendeesCsv([testAttendee(attendee)]));
    return row![header!.indexOf("Checked In")]!;
  };

  it("includes Checked In as the admitted count", () => {
    expect(checkedInCell({ checked_in: 1 })).toBe("1");
  });

  it("includes Checked In as 0 for not checked-in attendee", () => {
    expect(checkedInCell({ checked_in: 0 })).toBe("0");
  });

  it("a part booking exports its admitted count", () => {
    expect(checkedInCell({ checked_in: 2, quantity: 3 })).toBe("2");
  });

  it("includes ticket token and URL in CSV output", () => {
    const attendees = [testAttendee({ ticket_token: "abc123" })];
    const csv = generateAttendeesCsv(attendees);
    const lines = csv.split("\n");
    assertStringIncludes(lines[1] ?? "", "abc123");
    assertStringIncludes(lines[1] ?? "", "https://localhost/t/abc123");
  });

  it("includes Date column when includeDate is true", () => {
    const csv = generateAttendeesCsv([], true);
    expect(csv).toBe(
      "Date,Name,Email,Phone,Address,Special Instructions,Quantity,Ordered,Price Paid,Transaction ID,Checked In,Order Token,Order URL",
    );
  });

  it("includes date value in row when includeDate is true", () => {
    const attendees = [testAttendee({ date: "2026-03-15" })];
    const csv = generateAttendeesCsv(attendees, true);
    const lines = csv.split("\n");
    assertStringIncludes(lines[0] ?? "", "Date,Name");
    expect(lines[1]).toMatch(/^2026-03-15,/);
  });

  it("writes a multi-day booking's date as its first and last day", () => {
    // The stored end date is the day after the last day held, so a booking
    // from the 12th ending (exclusive) on the 15th reads "12 to 14".
    const attendees = [
      testAttendee({ date: "2026-06-12", end_date: "2026-06-15" }),
    ];
    const lines = generateAttendeesCsv(attendees, true).split("\n");
    expect(lines[1]).toMatch(/^2026-06-12 to 2026-06-14,/);
  });

  it("writes a one-day booking's stored range as the day alone", () => {
    const attendees = [
      testAttendee({ date: "2026-06-12", end_date: "2026-06-13" }),
    ];
    const lines = generateAttendeesCsv(attendees, true).split("\n");
    expect(lines[1]).toMatch(/^2026-06-12,/);
  });

  it("includes empty date in row when date is null", () => {
    const attendees = [testAttendee({ date: null })];
    const csv = generateAttendeesCsv(attendees, true);
    const lines = csv.split("\n");
    expect(lines[1]).toMatch(/^,John Doe/);
  });

  it("omits Date column when includeDate is false", () => {
    const attendees = [testAttendee({ date: "2026-03-15" })];
    const csv = generateAttendeesCsv(attendees, false);
    expect(csv.startsWith("Name,")).toBe(true);
    assert(!csv.includes("2026-03-15"));
  });
});

describe("csvDateRange", () => {
  it("names the stored end date when a booking's range cannot be read", () => {
    expect(() => csvDateRange("2026-09-01", "not-a-date")).toThrow(
      "a stored booking end date",
    );
  });
});

describe("generateAttendeesCsv with listingInfo", () => {
  beforeAll(setupAdminPageTest);

  it("includes Listing Date column when listingInfo has non-empty listingDate", () => {
    const listingInfo: CsvListingInfo = {
      listingDate: "2026-06-15T14:00:00.000Z",
      listingLocation: "",
    };
    const csv = generateAttendeesCsv([], false, listingInfo);
    assertStringIncludes(csv, "Listing Date,Name");
    assert(!csv.includes("Listing Location"));
  });

  it("includes Listing Location column when listingInfo has non-empty listingLocation", () => {
    const listingInfo: CsvListingInfo = {
      listingDate: "",
      listingLocation: "Village Hall",
    };
    const csv = generateAttendeesCsv([], false, listingInfo);
    assertStringIncludes(csv, "Listing Location,Name");
    assert(!csv.includes("Listing Date"));
  });

  it("includes both Listing Date and Listing Location columns", () => {
    const listingInfo: CsvListingInfo = {
      listingDate: "2026-06-15T14:00:00.000Z",
      listingLocation: "Village Hall",
    };
    const csv = generateAttendeesCsv([], false, listingInfo);
    assertStringIncludes(csv, "Listing Date,Listing Location,Name");
  });

  it("includes listing date and location values in rows", () => {
    const listingInfo: CsvListingInfo = {
      listingDate: "2026-06-15T14:00:00.000Z",
      listingLocation: "Village Hall",
    };
    const attendees = [testAttendee()];
    const csv = generateAttendeesCsv(attendees, false, listingInfo);
    const lines = csv.split("\n");
    // The UTC ISO listing datetime is shown as a date + time in the tz
    // (14:00 UTC = 15:00 BST in the default Europe/London timezone).
    assertStringIncludes(
      lines[1] ?? "",
      "2026-06-15 15:00,Village Hall,John Doe",
    );
  });

  it("renders the Listing Date (with time) in the given timezone", () => {
    const listingInfo: CsvListingInfo = {
      // 23:30 UTC is 00:30 the next day in BST (Europe/London).
      listingDate: "2026-06-15T23:30:00.000Z",
      listingLocation: "",
    };
    const attendees = [testAttendee()];
    const utc = generateAttendeesCsv(
      attendees,
      false,
      listingInfo,
      undefined,
      "UTC",
    );
    assertStringIncludes(utc.split("\n")[1] ?? "", "2026-06-15 23:30");
    const bst = generateAttendeesCsv(
      attendees,
      false,
      listingInfo,
      undefined,
      "Europe/London",
    );
    assertStringIncludes(bst.split("\n")[1] ?? "", "2026-06-16 00:30");
  });

  it("omits Listing Date and Listing Location when listingInfo is undefined", () => {
    const csv = generateAttendeesCsv([], false);
    assert(!csv.includes("Listing Date"));
    assert(!csv.includes("Listing Location"));
  });

  it("omits Listing Date and Listing Location when both are empty", () => {
    const listingInfo: CsvListingInfo = {
      listingDate: "",
      listingLocation: "",
    };
    const csv = generateAttendeesCsv([], false, listingInfo);
    assert(!csv.includes("Listing Date"));
    assert(!csv.includes("Listing Location"));
  });
});
