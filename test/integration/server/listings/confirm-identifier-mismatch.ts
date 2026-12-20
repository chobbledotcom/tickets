import { assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { adminFormPost, setupListingAndLogin } from "#test-utils/session.ts";

/** Both actions show the mismatch on the confirmation page. */
export const testConfirmIdentifierMismatch = (
  path: string,
  mismatchTestName: string,
  expectedMessage: string,
  setupExtra: (listingId: number) => Promise<void> = async () => {},
): void => {
  it(mismatchTestName, async () => {
    const { listing } = await setupListingAndLogin({
      maxAttendees: 100,
      name: "Test Listing",
      thankYouUrl: "https://example.com",
    });
    await setupExtra(listing.id);

    const { response } = await adminFormPost(path, {
      confirm_identifier: "wrong-identifier",
    });
    const html = await expectFormError(response, expectedMessage);
    assertStringIncludes(html, `action="${path}"`);
  });
};
