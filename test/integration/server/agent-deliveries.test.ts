import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { signCsrfToken } from "#shared/csrf.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { addDays } from "#shared/dates.ts";
import { todayInTz } from "#shared/timezone.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
  expectRefusalHeaders,
} from "#test-utils/assertions/redirect.ts";
import {
  expectIncludesAll,
  expectRedirect,
  expectSeeOther,
} from "#test-utils/assertions.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  agentHireDeliveriesHtml,
  assignOwnerAgents,
  fetchDeliveriesForDate,
  fetchDeliveriesHtml,
  makeBookingOn,
  makeTodayBooking,
  makeVan,
  markRequest,
} from "#test-utils/deliveries.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";
import {
  createTestAgentSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";

describeWithEnv("server (agent deliveries)", { db: true }, () => {
  it("agent sees their run sheet for today", async () => {
    const van = await makeVan("Van 1");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a1",
      username: "agent1",
    });
    // Two drop-off legs share a time, so the run-sheet sort's listing-name
    // tie-break (listing names are unique) resolves by name.
    await makeTodayBooking(van, van);
    await makeTodayBooking(van, van, 1, "Bouncy Castle 2");

    const response = await awaitTestRequest("/admin/deliveries", { cookie });
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      "Bouncy Castle",
      "Alice",
      "Drop-off",
      "Collection",
      "09:00",
    ]);
  });

  it("a one-day hire is collected the same day it is dropped off", async () => {
    const html = await agentHireDeliveriesHtml(1, "a13", "agent13");
    // Both legs fall in the Today section, before the Tomorrow heading.
    const tomorrowIdx = html.indexOf("Tomorrow");
    expect(html.indexOf("Drop-off")).toBeLessThan(tomorrowIdx);
    expect(html.indexOf("Collection")).toBeLessThan(tomorrowIdx);
    // Nothing is scheduled for tomorrow.
    assertStringIncludes(html, "Nothing scheduled");
  });

  it("a two-day hire is collected the day after it is dropped off", async () => {
    const html = await agentHireDeliveriesHtml(2, "a14", "agent14");
    // Drop-off is in the Today section; collection moves to the Tomorrow one.
    const tomorrowIdx = html.indexOf("Tomorrow");
    expect(html.indexOf("Drop-off")).toBeLessThan(tomorrowIdx);
    expect(html.indexOf("Collection")).toBeGreaterThan(tomorrowIdx);
  });

  it("agent with no assigned agents sees a prompt", async () => {
    const { cookie } = await createTestAgentSession({
      token: "a2",
      username: "agent2",
    });
    const response = await awaitTestRequest("/admin/deliveries", { cookie });
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), "no logistics agents assigned");
  });

  it("agent with agents but no bookings sees empty state", async () => {
    const van = await makeVan("Van 1");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a3",
      username: "agent3",
    });
    const response = await awaitTestRequest("/admin/deliveries", { cookie });
    assertStringIncludes(await response.text(), "No deliveries scheduled");
  });

  it("agent can mark a leg done and see it reflected", async () => {
    const van = await makeVan("Van 1");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a4",
      username: "agent4",
    });
    const { attendeeId, listingId } = await makeTodayBooking(van, van);

    const markResponse = await markRequest(cookie, {
      attendeeId: String(attendeeId),
      date: todayInTz(settings.timezone),
      done: "1",
      kind: "start",
      listingId: String(listingId),
    });
    expectRedirectWithFlash("/admin/deliveries", "Marked done")(markResponse);

    const after = await awaitTestRequest("/admin/deliveries", { cookie });
    assertStringIncludes(await after.text(), "Mark not done");

    // Toggling it back off takes the "not done" message branch.
    const unmark = await markRequest(cookie, {
      attendeeId: String(attendeeId),
      date: todayInTz(settings.timezone),
      done: "0",
      kind: "start",
      listingId: String(listingId),
    });
    expectRedirectWithFlash("/admin/deliveries", "Marked not done")(unmark);
    const reverted = await awaitTestRequest("/admin/deliveries", { cookie });
    assertStringIncludes(await reverted.text(), "Mark done");
  });

  it("marking a leg the agent does not own is rejected", async () => {
    const van = await makeVan("Van 1");
    const otherVan = await makeVan("Van 2");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a5",
      username: "agent5",
    });
    const { attendeeId, listingId } = await makeTodayBooking(
      otherVan,
      otherVan,
    );

    const response = await markRequest(cookie, {
      attendeeId: String(attendeeId),
      date: todayInTz(settings.timezone),
      done: "1",
      kind: "start",
      listingId: String(listingId),
    });
    await expectFormError(
      response,
      "That delivery is not assigned to you",
      403,
    );
  });

  it("marking with a date outside today or tomorrow is rejected", async () => {
    const van = await makeVan("Van 1");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a15",
      username: "agent15",
    });
    const { attendeeId, listingId } = await makeTodayBooking(van, van);

    const response = await markRequest(cookie, {
      attendeeId: String(attendeeId),
      date: addDays(testDate(todayInTz(settings.timezone)), 2),
      done: "1",
      kind: "start",
      listingId: String(listingId),
    });
    await expectFormError(response, "Invalid request", 403);

    const after = await awaitTestRequest("/admin/deliveries", { cookie });
    assertStringIncludes(await after.text(), "Mark done");
  });

  it("refuses a malformed mark without clearing a completed leg", async () => {
    const van = await makeVan("Van 1");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a6",
      username: "agent6",
    });
    const { attendeeId, listingId } = await makeTodayBooking(van, van);
    const missingId = {
      date: todayInTz(settings.timezone),
      done: "1",
      kind: "start",
      listingId: String(listingId),
    };
    const fields = { ...missingId, attendeeId: String(attendeeId) };
    expectSeeOther(await markRequest(cookie, fields), "/admin/deliveries");
    for (const invalid of [
      missingId,
      { ...fields, listingId: "0" },
      { ...fields, kind: "middle" },
      { ...fields, date: "2026-02-30" },
      { ...fields, done: "unknown" },
    ]) {
      const response = await markRequest(cookie, invalid);
      await expectFormError(response, "Invalid request");
    }
    const after = await awaitTestRequest("/admin/deliveries", { cookie });
    assertStringIncludes(await after.text(), "Mark not done");
  });

  it("checks CSRF before the mark fields and never echoes them", async () => {
    const response = await handleRequest(
      mockFormRequest(
        "/admin/deliveries/mark",
        { kind: "private-draft" },
        await testCookie(),
      ),
    );
    expectRefusalHeaders(response, 403);
    expect(await response.text()).not.toContain("private-draft");
  });

  it("visiting /admin redirects agents to their run sheet", async () => {
    const { cookie } = await createTestAgentSession({
      token: "a9",
      username: "agent9",
    });
    const response = await handleRequest(
      mockRequest("/admin/", { headers: { cookie } }),
    );
    expectRedirect(response, "/admin/deliveries");
  });

  it("login page redirects logged-in agents to their run sheet", async () => {
    const { cookie } = await createTestAgentSession({
      token: "a10",
      username: "agent10",
    });
    const response = await handleRequest(
      mockRequest("/admin/login", { headers: { cookie } }),
    );
    expectRedirect(response, "/admin/deliveries");
  });

  it("agents can log out", async () => {
    const { cookie } = await createTestAgentSession({
      token: "a11",
      username: "agent11",
    });
    const response = await handleRequest(
      mockFormRequest(
        "/admin/logout",
        { csrfToken: await testCsrfToken(cookie) },
        cookie,
      ),
    );
    expectSeeOther(response, "/admin");
  });

  it("unauthenticated visitors are redirected away from the run sheet", async () => {
    const response = await handleRequest(mockRequest("/admin/deliveries"));
    expect(response.status).toBe(302);
  });

  it("staff can view the run sheet and see the staff nav and Calendar submenu", async () => {
    await enableFeature("logistics");
    const html = await fetchDeliveriesHtml();
    // Staff (unlike agents) get the full navigation and the Calendar submenu
    // link to the deliveries page.
    expectIncludesAll(html, ['id="main-nav"', 'href="/admin/deliveries"']);
  });

  it("staff with no assigned agents see the no-agents prompt", async () => {
    const html = await fetchDeliveriesHtml();
    assertStringIncludes(html, "no logistics agents assigned");
  });

  it("staff can open a future date and see that day's deliveries", async () => {
    const van = await makeVan("Van 1");
    await assignOwnerAgents([van]);
    const today = testDate(todayInTz(settings.timezone));
    const future = addDays(today, 10);
    await makeBookingOn(van, van, future, 1, "Future Castle");

    const html = await fetchDeliveriesForDate(future);
    // The picked day's booking is shown, headed by its full date label (it is
    // neither today nor tomorrow).
    expectIncludesAll(html, ["Future Castle", formatDateLabel(future)]);
  });

  it("staff can mark a leg done on a future date they opened", async () => {
    // Agents are pinned to today/tomorrow, but staff may open any date — so a
    // mark on a far-future run-sheet day must be accepted, not rejected as an
    // out-of-window date.
    const van = await makeVan("Van 1");
    await assignOwnerAgents([van]);
    const future = addDays(testDate(todayInTz(settings.timezone)), 10);
    const { attendeeId, listingId } = await makeBookingOn(
      van,
      van,
      future,
      1,
      "Future Castle",
    );

    const response = await markRequest(await testCookie(), {
      attendeeId: String(attendeeId),
      date: future,
      done: "1",
      kind: "start",
      listingId: String(listingId),
    });
    expectSeeOther(response, "/admin/deliveries");

    const html = await fetchDeliveriesForDate(future);
    assertStringIncludes(html, "Mark not done");
  });

  it("staff run sheet offers a date picker linking to their delivery dates", async () => {
    const van = await makeVan("Van 1");
    await assignOwnerAgents([van]);
    const future = addDays(testDate(todayInTz(settings.timezone)), 10);
    await makeBookingOn(van, van, future, 1, "Future Castle");

    const html = await fetchDeliveriesHtml();
    // The shared calendar picker renders, with the future delivery date as a
    // selectable link back into the run sheet.
    expectIncludesAll(html, [
      "date-picker",
      `/admin/deliveries?date=${future}`,
    ]);
  });

  it("an agent cannot steer the date — the ?date= param is ignored", async () => {
    const van = await makeVan("Van 1");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a15",
      username: "agent15",
    });
    const today = testDate(todayInTz(settings.timezone));
    const future = addDays(today, 10);
    await makeBookingOn(van, van, today, 1, "Today Castle");
    await makeBookingOn(van, van, future, 1, "Future Castle");

    const response = await awaitTestRequest(
      `/admin/deliveries?date=${future}`,
      { cookie },
    );
    const html = await response.text();
    // The agent stays pinned to today and tomorrow: today's booking shows, the
    // future one the param asked for does not, and no date picker is offered.
    assertStringIncludes(html, "Today Castle");
    assert(!html.includes("Future Castle"));
    assert(!html.includes("date-picker"));
  });

  it("logging in as an agent lands on the run sheet", async () => {
    const van = await makeVan("Van 1");
    await createTestAgentSession({
      agentIds: [van],
      password: "agentpass123",
      token: "a12",
      username: "loginagent",
    });
    const response = await handleRequest(
      mockFormRequest("/admin/login", {
        csrfToken: await signCsrfToken(),
        password: "agentpass123",
        username: "loginagent",
      }),
    );
    expectSeeOther(response, "/admin/deliveries");
  });
});
