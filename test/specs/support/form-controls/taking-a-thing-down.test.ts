/**
 * Taking a thing down from its own page: following the Actions tab, then the
 * link that takes it down, then typing its name to confirm.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { takeDownFromActions } from "#test/specs/support/form-controls.ts";
import { recordingPage } from "#test-utils/test-browser/helpers.ts";

describe("taking a thing down from its own page", () => {
  /** A browser stand-in that remembers which links were followed and what
   * was sent, so the order of the journey can be seen. */
  const pageWithActions = () => {
    const followed: string[] = [];
    const { browser, sent } = recordingPage(
      '<form action="/delete" method="post"><input name="confirmIdentifier"><button>Delete</button></form>',
    );
    return {
      browser: {
        clickLink: (text: string) => {
          followed.push(text);
          return Promise.resolve();
        },
        pageText: "Page deleted",
        selectForm: browser.selectForm.bind(browser),
        sendSelectedForm: browser.sendSelectedForm.bind(browser),
      },
      followed,
      sent,
    };
  };

  /** One take-down, run through the helper the stories use. */
  const takeDown = (page: ReturnType<typeof pageWithActions>) =>
    takeDownFromActions(page.browser, "Directions", {
      deleteLink: "Delete page",
      submit: "Delete",
    });

  /** The page after one take-down has been run through it. */
  const afterTakingDown = async () => {
    const page = pageWithActions();
    await takeDown(page);
    return page;
  };

  it("follows the Actions tab, then the delete link", async () => {
    expect((await afterTakingDown()).followed).toEqual([
      t("entity.tab.actions"),
      "Delete page",
    ]);
  });

  it("types the name into the box the page asks for", async () => {
    const page = await afterTakingDown();
    expect(Object.fromEntries(new URLSearchParams(page.sent().body))).toEqual({
      confirmIdentifier: "Directions",
    });
  });

  it("hands back what the site said", async () => {
    expect(await takeDown(pageWithActions())).toBe("Page deleted");
  });
});
