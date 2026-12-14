import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { t } from "#i18n";
import {
  adminPageHtmlAt,
  newcomerReading,
  ORGANISER,
} from "#test/specs/support/browser.ts";
import {
  everyFeatureName,
  featureNamed,
  featurePageHtml,
  featureRowOn,
  keepSiteForReadingOnly,
  linkToFeature,
  ownerChoosesFeature,
  ownerLooksAtSettings,
  ownerOpensFeature,
  ownerOpensFeatureChoice,
  ownerSendsTheChoiceTheyOpened,
  statusIn,
} from "#test/specs/support/features.ts";
import {
  checkboxValueOffered,
  choicesForQuestion,
  tickedCheckboxes,
  usableCheckboxesOn,
} from "#test/specs/support/form-controls/reading.ts";
import {
  type TicketsWorld,
  whatTheyWereTold,
} from "#test/specs/support/world.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { saveAModifier } from "#test-utils/settings.ts";

/** The field the two radios send under. It never reaches a story — the owner
 * reads Yes and No, so that is what the story says. */
const CHOICE_FIELD = "enabled";

const ownerEnables = ownerChoosesFeature(true);
const ownerDisables = ownerChoosesFeature(false);

Given(
  "the site already holds a saved Modifiers item",
  async (): Promise<void> => {
    await saveAModifier();
  },
);

Given("the site is kept for reading only", function (this: TicketsWorld): void {
  keepSiteForReadingOnly(this);
});

// Cucumber matches on the text alone, so this is registered once and the
// story reaches it under Given or When as its own sentence needs.
When(
  "the owner enables {string}",
  function (this: TicketsWorld, printed: string): Promise<void> {
    return ownerEnables(this, printed);
  },
);

When(
  "the owner disables {string}",
  function (this: TicketsWorld, printed: string): Promise<void> {
    return ownerDisables(this, printed);
  },
);

When(
  "the owner looks at their settings",
  function (this: TicketsWorld): Promise<void> {
    return ownerLooksAtSettings(this);
  },
);

When(
  "the owner opens the {string} feature",
  function (this: TicketsWorld, printed: string): Promise<void> {
    return ownerOpensFeature(this, printed);
  },
);

Then(
  "every feature is listed as Disabled",
  async function (this: TicketsWorld): Promise<void> {
    const list = whatTheyWereTold(this, ORGANISER);
    // Every feature's own row, not one word found anywhere: a list that named
    // eight and said Enabled against one would pass a single search.
    for (const name of await everyFeatureName()) {
      // The row has to name the feature too. A row that kept its address and
      // its status while losing its words is not a feature listed.
      const row = await featureRowOn(list, name);
      assertStringIncludes(row, name);
      expect(statusIn(row, name)).toBe(t("features.status.disabled"));
    }
  },
);

Then(
  "every feature links to the page that explains it",
  async function (this: TicketsWorld): Promise<void> {
    const list = whatTheyWereTold(this, ORGANISER);
    for (const name of await everyFeatureName()) {
      assertStringIncludes(list, linkToFeature(await featureNamed(name)));
    }
  },
);

Then(
  "{string} is listed as Enabled",
  async function (this: TicketsWorld, printed: string): Promise<void> {
    const list = whatTheyWereTold(this, ORGANISER);
    const row = await featureRowOn(list, printed);
    expect(statusIn(row, printed)).toBe(t("features.status.enabled"));
  },
);

Then(
  "they are told what {string} does, above the choice",
  async function (this: TicketsWorld, printed: string): Promise<void> {
    const page = whatTheyWereTold(this, ORGANISER);
    const feature = await featureNamed(printed);
    // Named as well as described: a correctly explained page with no name on
    // it leaves the owner guessing which feature they are about to change.
    assertStringIncludes(page, t(feature.labelKey));
    const says = t(feature.descriptionKey);
    assertStringIncludes(page, says);
    // Where each sits, not merely that both are there: a page that offered
    // the choice first would ask the owner to decide before reading.
    const choice = page.indexOf(`name="${CHOICE_FIELD}"`);
    expect(choice).toBeGreaterThan(-1);
    expect(page.indexOf(says)).toBeLessThan(choice);
  },
);

Then("they are offered the choice", function (this: TicketsWorld): void {
  const page = whatTheyWereTold(this, ORGANISER);
  // One box offers both states, so the page never needs the two radios a
  // yes/no pair used to carry.
  expect(checkboxValueOffered(page, CHOICE_FIELD)).toBe("true");
  expect(choicesForQuestion(page, CHOICE_FIELD)).toEqual([]);
});

Then("they are offered no choice", function (this: TicketsWorld): void {
  const page = whatTheyWereTold(this, ORGANISER);
  expect(choicesForQuestion(page, CHOICE_FIELD)).toEqual([]);
  expect(
    usableCheckboxesOn(page).filter((box) => box.field === CHOICE_FIELD),
  ).toEqual([]);
});

Then(
  "the owner is told {string}",
  function (this: TicketsWorld, message: string): void {
    assertStringIncludes(whatTheyWereTold(this, ORGANISER), message);
  },
);

Then(
  "the activity log says {string}",
  async function (this: TicketsWorld, message: string): Promise<void> {
    assertArrayIncludes(await activityMessages(), [message]);
  },
);

Then(
  "the owner is not told {string}",
  function (this: TicketsWorld, message: string): void {
    assert(!whatTheyWereTold(this, ORGANISER).includes(message));
  },
);

Then(
  "the activity log does not say {string}",
  async function (this: TicketsWorld, message: string): Promise<void> {
    assert(!(await activityMessages()).includes(message));
  },
);

/** What the feature's own page offers when it is opened again. Reading the
 * checkbox the page ticked proves the choice was kept and rendered back, which
 * a stored value alone would not. */
const comesBackOffering = (answer: string) =>
  async function (this: TicketsWorld, printed: string): Promise<void> {
    const page = await featurePageHtml(this, printed);
    expect(tickedCheckboxes(page, CHOICE_FIELD)).toEqual(
      answer === "true" ? ["true"] : [],
    );
  };

Then("the {string} page comes back offering Yes", comesBackOffering("true"));

Then("the {string} page comes back offering No", comesBackOffering("false"));

/** What the feature's own page says about it, always read beside the feature's
 * own name, so a page about some other feature could never answer for it. */
const pageAboutFeatureSays = (...keys: string[]) =>
  async function (this: TicketsWorld, printed: string): Promise<void> {
    const page = whatTheyWereTold(this, ORGANISER);
    assertStringIncludes(page, t((await featureNamed(printed)).labelKey));
    for (const key of keys) assertStringIncludes(page, t(key));
  };

Then(
  "they are told {string} is in use",
  pageAboutFeatureSays("features.in_use"),
);

Then(
  "they are told {string} is Disabled",
  pageAboutFeatureSays("features.status_label", "features.status.disabled"),
);

Then(
  "they are told to remove its saved items first",
  function (this: TicketsWorld): void {
    assertStringIncludes(
      whatTheyWereTold(this, ORGANISER),
      t("features.in_use_help"),
    );
  },
);

When(
  "the owner opens the {string} feature, still offering the choice",
  function (this: TicketsWorld, printed: string): Promise<void> {
    return ownerOpensFeatureChoice(this, printed);
  },
);

When(
  "an item that uses {string} is saved on the site",
  async function (this: TicketsWorld, printed: string): Promise<void> {
    // The item the features list counts under this name is a modifier; a
    // story naming another feature here would lie about what was saved.
    if (printed !== "Modifiers") {
      throw new Error(`This story saves no ${printed} item`);
    }
    await saveAModifier("Fee");
  },
);

When(
  "the owner sends the choice they opened, saying {string} is disabled",
  function (this: TicketsWorld, printed: string): Promise<void> {
    return ownerSendsTheChoiceTheyOpened(this, printed, false);
  },
);

Then(
  "{string} is still enabled",
  async function (this: TicketsWorld, printed: string): Promise<void> {
    // Read off the page the site serves now: the status line is what the
    // owner would see.
    const page = await featurePageHtml(this, printed);
    expectIncludesAll(page, [
      t("features.status_label"),
      t("features.status.enabled"),
    ]);
  },
);

Then(
  "the saved {string} item still works",
  async function (this: TicketsWorld, printed: string): Promise<void> {
    if (printed !== "Modifiers") {
      throw new Error(`This story saves no ${printed} item`);
    }
    // The item the owner manages on their own list: the list showing it is
    // what "still works" reads like.
    const page = await adminPageHtmlAt(this, "/admin/modifiers");
    assertStringIncludes(page, "Fee");
  },
);

Then(
  "a visitor opening the front page is sent to sign in",
  async function (this: TicketsWorld): Promise<void> {
    expect((await newcomerReading("/")).landedOn).toBe("/admin/login");
  },
);

Then(
  "a visitor can read the front page",
  async function (this: TicketsWorld): Promise<void> {
    // Where they ended up is not enough on its own: a visitor left at "/"
    // is there whether the page came back or broke, so the answer is read
    // too.
    const { answered, landedOn } = await newcomerReading("/");
    expect(answered).toBe(200);
    expect(landedOn).toBe("/");
  },
);
