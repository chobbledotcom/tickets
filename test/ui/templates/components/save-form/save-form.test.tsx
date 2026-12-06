import { assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { SaveForm } from "#templates/components/save-form.tsx";

it("disables the submit button when told to", () => {
  const html = String(
    <SaveForm action="/x" disabled submitIcon="save" submitLabel="Save" />,
  );
  assertStringIncludes(html, '<button disabled type="submit">');
});

it("keeps the submit button enabled without disabled", () => {
  const html = String(
    <SaveForm action="/x" submitIcon="save" submitLabel="Save" />,
  );
  assertStringIncludes(html, '<button type="submit">');
});

it("passes the submit class through to the button", () => {
  const html = String(
    <SaveForm
      action="/x"
      submitClass="danger"
      submitIcon="save"
      submitLabel="Delete"
    />,
  );
  assertStringIncludes(html, '<button class="danger" type="submit">');
});
