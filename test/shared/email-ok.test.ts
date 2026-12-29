import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { sendEmailOk, sendEmailReport } from "#shared/email-ok.ts";
import { minimalEmailMessage, testEmailConfig } from "#test-utils/email.ts";
import { useFetchStub } from "#test-utils/fetch-stub.ts";

describe("sendEmailOk", () => {
  const fetch = useFetchStub();

  it("returns true when the provider accepts the send", async () => {
    expect(await sendEmailOk(testEmailConfig, minimalEmailMessage)).toBe(true);
  });

  it("returns false when the provider rejects the send", async () => {
    fetch.restubFetch(() =>
      Promise.resolve(new Response("Forbidden", { status: 403 })),
    );

    using _errorSpy = spy(console, "error");
    expect(await sendEmailOk(testEmailConfig, minimalEmailMessage)).toBe(false);
  });

  it("returns the delivery report from sendEmailReport", async () => {
    fetch.restubFetch(() =>
      Promise.resolve(new Response("Forbidden", { status: 403 })),
    );

    using _errorSpy = spy(console, "error");
    expect(
      await sendEmailReport(testEmailConfig, minimalEmailMessage),
    ).toMatchObject({ delivered: false, status: 403 });
  });
});
