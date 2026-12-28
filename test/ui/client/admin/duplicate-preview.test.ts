import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { initDuplicatePreview } from "#src/ui/client/admin/duplicate-preview.ts";
import { setValue } from "#src/ui/client/dom.ts";
import {
  createDomInstaller,
  fireEvent,
  requireElement,
} from "#test-utils/happy-dom.ts";

describe("initDuplicatePreview", () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  it("does nothing when required preview elements are missing", () => {
    const window = dom.installDom("<div>No preview here</div>");
    initDuplicatePreview();
    expect(window.document.body.textContent).toBe("No preview here");
  });

  it("does nothing when the embedded listings JSON is invalid", () => {
    const window = dom.installDom(`
      <form data-duplicate-preview>
        <input name="nameFind" value="" />
        <input name="nameReplace" value="" />
        <input name="dateFind" value="" />
        <input name="dateReplace" value="" />
        <table><tbody data-duplicate-preview-rows></tbody></table>
        <script id="duplicate-preview-listings" type="application/json">not-json</script>
      </form>
    `);
    initDuplicatePreview();
    expect(window.document.querySelectorAll("tr")).toHaveLength(0);
  });

  it("does nothing when the embedded listings script has null textContent", () => {
    const window = dom.installDom(`
      <form data-duplicate-preview>
        <input name="nameFind" value="" />
        <input name="nameReplace" value="" />
        <input name="dateFind" value="" />
        <input name="dateReplace" value="" />
        <table><tbody data-duplicate-preview-rows></tbody></table>
        <script id="duplicate-preview-listings" type="application/json"></script>
      </form>
    `);
    const data = window.document.getElementById("duplicate-preview-listings");
    Object.defineProperty(data, "textContent", { value: null });
    initDuplicatePreview();
    expect(window.document.querySelectorAll("tr")).toHaveLength(0);
  });

  it("updates new name and new date cells live as plain text", () => {
    const listings = [
      { date: "2026-03-02T18:00:00.000Z", id: 1, name: "First Night" },
    ];
    const window = dom.installDom(`
      <form data-duplicate-preview>
        <input name="nameFind" value="" />
        <input name="nameReplace" value="" />
        <input name="dateFind" value="" />
        <input name="dateReplace" value="" />
        <table>
          <tbody data-duplicate-preview-rows>
            <tr data-listing-id="1">
              <td data-preview-original-name>First Night</td>
              <td data-preview-new-name>First Night</td>
              <td data-preview-original-date>2026-03-02 18:00</td>
              <td data-preview-new-date>2026-03-02 18:00</td>
            </tr>
          </tbody>
        </table>
        <script id="duplicate-preview-listings" type="application/json">${JSON.stringify(listings)}</script>
      </form>
    `);
    initDuplicatePreview();

    const setField = (name: string, value: string) => {
      const input = requireElement<HTMLInputElement>(
        window.document,
        `input[name="${name}"]`,
      );
      setValue(input, value);
      fireEvent(input, new window.Event("input"));
    };

    setField("nameFind", "First");
    setField("nameReplace", "<b>Second</b>");
    setField("dateFind", "2026-03-02");
    setField("dateReplace", "2026-03-09");

    const nameCell = requireElement(window.document, "[data-preview-new-name]");
    const dateCell = requireElement(window.document, "[data-preview-new-date]");
    expect(nameCell.textContent).toBe("<b>Second</b> Night");
    expect(nameCell.querySelector("b")).toBeNull();
    expect(dateCell.textContent).toBe("2026-03-09 18:00");
  });
});
