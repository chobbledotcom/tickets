import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import {
  resetEffectiveDomain,
  setEffectiveDomainForTest,
} from "#shared/config.ts";
import { buildCheckinUrl, buildTicketUrl } from "#shared/tickets/url.ts";

const DOMAIN = "tickets.example.com";
const entry = (ticket_token: string) => ({ attendee: { ticket_token } });

describe("buildTicketUrl", () => {
  beforeEach(() => setEffectiveDomainForTest(DOMAIN));
  afterEach(() => resetEffectiveDomain());

  it("joins each attendee's token with '+' under the /t path", () => {
    expect(buildTicketUrl([entry("aaa"), entry("bbb"), entry("ccc")])).toBe(
      `https://${DOMAIN}/t/aaa+bbb+ccc`,
    );
  });

  it("renders a single token without any separator", () => {
    expect(buildTicketUrl([entry("solo")])).toBe(`https://${DOMAIN}/t/solo`);
  });

  it("de-duplicates repeated tokens, preserving first-seen order", () => {
    expect(
      buildTicketUrl([
        entry("a"),
        entry("b"),
        entry("a"),
        entry("c"),
        entry("b"),
      ]),
    ).toBe(`https://${DOMAIN}/t/a+b+c`);
  });

  it("produces a trailing /t/ with no tokens for an empty selection", () => {
    expect(buildTicketUrl([])).toBe(`https://${DOMAIN}/t/`);
  });

  it("uses the effective domain (falling back to localhost when unset)", () => {
    resetEffectiveDomain();
    expect(buildTicketUrl([entry("x")])).toBe("https://localhost/t/x");
  });
});

describe("buildCheckinUrl", () => {
  beforeEach(() => setEffectiveDomainForTest(DOMAIN));
  afterEach(() => resetEffectiveDomain());

  it("builds the single-token check-in URL under /checkin", () => {
    expect(buildCheckinUrl("tok123")).toBe(`https://${DOMAIN}/checkin/tok123`);
  });

  it("uses the effective domain (falling back to localhost when unset)", () => {
    resetEffectiveDomain();
    expect(buildCheckinUrl("tok123")).toBe("https://localhost/checkin/tok123");
  });
});
