import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { AttendeeTableBlock } from "#templates/admin/attendee-table-block.tsx";
import { makeOpts } from "#test/ui/templates/attendee-table/shared.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";

describe("AttendeeTableBlock", () => {
  beforeAll(setupAdminPageTest);

  it("uses the attendee table's single scroll wrapper", () => {
    const html = String(<AttendeeTableBlock options={makeOpts()} />);

    expect(html.match(/class="table-scroll"/g)).toHaveLength(1);
    assert(!html.includes("table-actions"));
  });

  it("renders supplied actions after the table", () => {
    const html = String(
      <AttendeeTableBlock
        actions={<a href="/export">Export attendees</a>}
        options={makeOpts()}
      />,
    );

    assertStringIncludes(
      html,
      '</table></div><div class="table-actions"><a href="/export">Export attendees</a></div>',
    );
  });
});
