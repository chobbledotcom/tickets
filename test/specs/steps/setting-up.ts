import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import {
  browserSeenBy,
  LATECOMER,
  newcomerReading,
  rememberBrowser,
} from "#test/specs/support/browser.ts";
import {
  expectInlineError,
  expectPostRedirect,
} from "#test/specs/support/flash.ts";
import {
  aNameTheBrowserRefuses,
  aSiteNobodyHasSetUp,
  firstOwnerCanSignIn,
  GOOD_PASSWORD,
  latecomerCanSignIn,
  latecomerSendsSetup,
  openingSetupAgain,
  openSetup,
  setupBrowser,
  somebodySetsUp,
} from "#test/specs/support/setting-up.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";

Given("nobody has set the site up", (): Promise<void> => aSiteNobodyHasSetUp());

Given("the site has been set up", (): void => {
  // Every scenario starts on a site the harness already set up, so this is the
  // state as given — named so the story reads for itself.
});

Then(
  "a newcomer is told the site is not ready",
  async function (this: TicketsWorld): Promise<void> {
    const { said } = await newcomerReading("/");
    assertStringIncludes(said, t("public.not_activated.message"));
  },
);

Then(
  "the way to set it up is there for them",
  async function (this: TicketsWorld): Promise<void> {
    const { answered, said } = await newcomerReading("/setup/");
    expect(answered).toBe(200);
    assertStringIncludes(said, t("setup.heading"));
  },
);

When(
  "somebody sets the site up",
  function (this: TicketsWorld): Promise<string> {
    return somebodySetsUp(this, GOOD_PASSWORD, GOOD_PASSWORD);
  },
);

When(
  "somebody sets the site up typing a different password the second time",
  function (this: TicketsWorld): Promise<string> {
    return somebodySetsUp(this, GOOD_PASSWORD, `${GOOD_PASSWORD}-oops`);
  },
);

When(
  "somebody sets the site up typing a name that starts with a hyphen",
  (): Promise<void> => aNameTheBrowserRefuses(),
);

const expectSetupComplete = (world: TicketsWorld): void => {
  const browser = setupBrowser(world);
  expectPostRedirect(browser, "/setup/complete");
  assertStringIncludes(browser.pageText, t("setup.complete.heading"));
};

Then("they are told the site is set up", function (this: TicketsWorld): void {
  expectSetupComplete(this);
});

Then(
  "the owner they made can sign in",
  async function (this: TicketsWorld): Promise<void> {
    expect(await firstOwnerCanSignIn(GOOD_PASSWORD)).toBe(true);
  },
);

Then(
  "they are told the passwords do not match",
  function (this: TicketsWorld): void {
    expectInlineError(setupBrowser(this), t("error.passwords_mismatch"));
  },
);

Then(
  "the site is still not set up",
  async function (this: TicketsWorld): Promise<void> {
    // The refusal has to have changed nothing: a site that made the owner and
    // then complained would still be somebody else's site now.
    expect(await firstOwnerCanSignIn(GOOD_PASSWORD)).toBe(false);
    const { said } = await newcomerReading("/");
    assertStringIncludes(said, t("public.not_activated.message"));
  },
);

When(
  "somebody sends the setup form two hours after they open it",
  async function (this: TicketsWorld): Promise<void> {
    const browser = rememberBrowser(this, LATECOMER, await openSetup());
    using clock = new FakeTime();
    clock.tick(2 * 60 * 60 * 1000);
    await latecomerSendsSetup(browser);
  },
);

Then(
  "the site asks them to try setup again",
  function (this: TicketsWorld): void {
    expectInlineError(
      browserSeenBy(this, LATECOMER),
      t("error.csrf_invalid"),
      403,
    );
  },
);

Given(
  "somebody else already had the setup page open",
  async function (this: TicketsWorld): Promise<void> {
    rememberBrowser(this, LATECOMER, await openSetup());
  },
);

When(
  "they send their setup after the site is somebody's",
  function (this: TicketsWorld): Promise<void> {
    return latecomerSendsSetup(browserSeenBy(this, LATECOMER));
  },
);

Then(
  "the site still belongs to the first owner",
  async function (this: TicketsWorld): Promise<void> {
    // Setting up again would make a second owner and replace the keys that
    // protect everybody's details, so the first owner would lose their site.
    expectInlineError(
      browserSeenBy(this, LATECOMER),
      "Someone already set up this site. Log in to continue.",
      409,
    );
    expect(await latecomerCanSignIn()).toBe(false);
    expect(await firstOwnerCanSignIn(GOOD_PASSWORD)).toBe(true);
  },
);

Then(
  "opening the way to set it up leads away from it",
  async function (this: TicketsWorld): Promise<void> {
    const { landedOn, stillOffered } = await openingSetupAgain();
    expect(stillOffered).toBe(false);
    expect(landedOn).not.toBe("/setup");
  },
);

Then(
  "the site can still be set up afterwards",
  async function (this: TicketsWorld): Promise<void> {
    // A refusal that made the owner anyway and then stopped short would leave
    // the site unable to be set up at all — the username is taken and nobody
    // can sign in. Setting it up properly now is what proves nothing was left.
    await somebodySetsUp(this, GOOD_PASSWORD, GOOD_PASSWORD);
    expectSetupComplete(this);
    expect(await firstOwnerCanSignIn(GOOD_PASSWORD)).toBe(true);
  },
);
