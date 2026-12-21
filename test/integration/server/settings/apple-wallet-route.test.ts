import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { unzipSync } from "#shared/zip.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectOmitsAll } from "#test-utils/assertions/omissions.ts";
import { getHeader } from "#test-utils/assertions.ts";
import { configureAppleWallet, generateTestCerts } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeWithToken } from "#test-utils/db-helpers/attendees.ts";
import { attendeeWithoutBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  expectMultiTokenPass404,
  expectPassRouteRejectsPost,
  expectWalletCacheControl,
  expectWalletPass404,
  walletAliceToken,
} from "#test-utils/wallet-passes.ts";

const testCerts = generateTestCerts();

const fetchPkpassResponse = (token: string) =>
  awaitTestRequest(`/wallet/${token}.pkpass`);

interface PkpassJson {
  authenticationToken: string;
  eventTicket: { primaryFields: { value: string }[] };
  passTypeIdentifier: string;
  serialNumber: string;
  teamIdentifier: string;
  webServiceURL: string;
}

const parsePkpassJson = async (token: string): Promise<PkpassJson> => {
  const response = await fetchPkpassResponse(token);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const files = unzipSync(bytes);
  return JSON.parse(new TextDecoder().decode(files["pass.json"]!));
};

const fetchWalletTicketBody = async (token: string): Promise<string> => {
  const response = await awaitTestRequest(`/t/${token}`);
  return response.text();
};

const expectValidPkpassForNewAttendee = async () => {
  const token = await walletAliceToken();
  const response = await fetchPkpassResponse(token);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe(
    "application/vnd.apple.pkpass",
  );
  return { response, token };
};

const setWalletEnvVars = () =>
  withEnv({
    APPLE_WALLET_PASS_TYPE_ID: "pass.com.env.tickets",
    APPLE_WALLET_SIGNING_CERT: testCerts.signingCert,
    APPLE_WALLET_SIGNING_KEY: testCerts.signingKey,
    APPLE_WALLET_TEAM_ID: "ENVTEAM001",
    APPLE_WALLET_WWDR_CERT: testCerts.wwdrCert,
  });

describeWithEnv("wallet route (/wallet/:token)", { db: true }, () => {
  it("returns 404 when Apple Wallet is not configured", async () => {
    const token = await walletAliceToken();
    await expectWalletPass404(`/wallet/${token}.pkpass`);
  });

  it("returns 404 for invalid token", async () => {
    await configureAppleWallet();
    await expectWalletPass404("/wallet/nonexistent-token.pkpass");
  });

  it("returns 404 for orphaned attendee with no listing links", async () => {
    await configureAppleWallet();
    const { token } = await attendeeWithoutBookings(
      "Orphan",
      "orphan@test.com",
    );
    await expectWalletPass404(`/wallet/${token}.pkpass`);
  });

  it("returns 404 for multi-token request", async () => {
    await configureAppleWallet();
    await expectMultiTokenPass404(
      (first, second) => `/wallet/${first}+${second}.pkpass`,
    );
  });

  it("returns 404 without .pkpass extension", async () => {
    const token = await walletAliceToken(configureAppleWallet);
    await expectWalletPass404(`/wallet/${token}`);
  });

  it("returns pkpass with correct content type", async () => {
    await configureAppleWallet();
    await expectValidPkpassForNewAttendee();
  });

  it("returns pkpass with cache-control headers", async () => {
    const token = await walletAliceToken(configureAppleWallet);
    const response = await fetchPkpassResponse(token);
    expectWalletCacheControl(response);
  });

  it("returns pkpass with inline content-disposition for iOS compatibility", async () => {
    const token = await walletAliceToken(configureAppleWallet);
    const response = await fetchPkpassResponse(token);
    const disposition = getHeader(response, "Content-Disposition");
    assertStringIncludes(disposition, "inline");
    assertStringIncludes(disposition, "ticket.pkpass");
  });

  it("returns pkpass with Content-Length header for iOS compatibility", async () => {
    const token = await walletAliceToken(configureAppleWallet);
    const response = await fetchPkpassResponse(token);
    const contentLength = response.headers.get("Content-Length");
    expect(contentLength).not.toBeNull();
    const body = new Uint8Array(await response.arrayBuffer());
    expect(Number(contentLength)).toBe(body.byteLength);
  });

  it("pkpass is a valid ZIP containing pass.json, manifest.json, and signature", async () => {
    const token = await walletAliceToken(configureAppleWallet);
    const response = await fetchPkpassResponse(token);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const files = unzipSync(bytes);

    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(["pass.json", "manifest.json", "signature"]),
    );
  });

  it("pass.json contains correct listing data", async () => {
    await configureAppleWallet();
    const { listing, token } = await createTestAttendeeWithToken(
      "Alice",
      "alice@test.com",
      { date: "2026-06-15T19:00", location: "Town Hall" },
    );

    const passJson = await parsePkpassJson(token);

    expect(passJson.passTypeIdentifier).toBe("pass.com.test.tickets");
    expect(passJson.teamIdentifier).toBe("TESTTEAM01");
    expect(passJson.serialNumber).toBe(token);
    expect(passJson.eventTicket.primaryFields[0]?.value).toBe(listing.name);
  });

  it("pass.json includes webServiceURL and authenticationToken for auto-updates", async () => {
    const token = await walletAliceToken(configureAppleWallet);
    const passJson = await parsePkpassJson(token);
    expect(passJson.webServiceURL).toBe("https://localhost");
    expect(passJson.authenticationToken).toBe(token.padEnd(16, "-"));
    expect(passJson.authenticationToken.length).toBeGreaterThanOrEqual(16);
  });

  it("advertises GET when a visitor posts to the pass address", async () => {
    const { routeWallet } = await import("#routes/wallet/index.ts");
    await expectPassRouteRejectsPost(routeWallet, "/wallet/some-token.pkpass");
  });

  it("wallet route works with env var config", async () => {
    using _env = setWalletEnvVars();
    const { token } = await expectValidPkpassForNewAttendee();

    const passJson = await parsePkpassJson(token);
    expect(passJson.passTypeIdentifier).toBe("pass.com.env.tickets");
    expect(passJson.teamIdentifier).toBe("ENVTEAM001");
  });
});

describeWithEnv("ticket view wallet link", { db: true }, () => {
  it("does not show wallet link when Apple Wallet is not configured", async () => {
    const token = await walletAliceToken();
    const body = await fetchWalletTicketBody(token);
    expectOmitsAll(body, ["wallet-link", "Apple Wallet"]);
  });

  it("shows wallet link when Apple Wallet is configured", async () => {
    const token = await walletAliceToken(configureAppleWallet);
    const body = await fetchWalletTicketBody(token);
    assertStringIncludes(body, "wallet-link");
    assertStringIncludes(body, "Apple Wallet");
    assertStringIncludes(body, `/wallet/${token}.pkpass`);
  });

  it("ticket view shows wallet link with env var config", async () => {
    using _env = setWalletEnvVars();
    const token = await walletAliceToken();
    const body = await fetchWalletTicketBody(token);
    assertStringIncludes(body, "wallet-link");
    assertStringIncludes(body, "Apple Wallet");
  });
});
