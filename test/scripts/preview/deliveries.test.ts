import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { assignTourVan, ensureTourVan } from "#scripts/preview/deliveries.ts";
import {
  createSiteClient,
  type SiteClient,
} from "#scripts/preview/site-client.ts";
import { FORM_TOKEN, htmlPage, redirect } from "./fake-site.ts";

const AGENTS = "/admin/logistics";
const PATH = "/admin/attendees/12/logistics";
const ORIGIN = "https://site.example";
const assign = (client: SiteClient) =>
  assignTourVan(client, 7, 12, "09:00", "16:30");

const site = (
  html: string,
  post: (request: Request) => Response | Promise<Response>,
) =>
  createSiteClient(ORIGIN, async (request) =>
    request.method === "GET" ? htmlPage(html) : await post(request),
  );

const FORM = `<form action="${PATH}">${FORM_TOKEN}
  <textarea name="address">\n12 Hill &amp; Dale</textarea>
  <input name="lat" value="51.1"><input name="lng" value="-1.2">
  <input name="splitLogisticsAgents" type="checkbox" value="1">
  <input name="logisticsStartTime" value=""><input name="logisticsEndTime" value="">
  <select name="logisticsStart"><option selected value="">None</option><option value="7">Tour Van</option></select>
  <select name="logisticsEnd"><option selected value="">None</option><option value="7">Tour Van</option></select>
</form>`;

describe("preview deliveries", () => {
  it("stops if the logistics page does not open", async () => {
    const client = createSiteClient(ORIGIN, () =>
      Promise.resolve(htmlPage("Not found", 404)),
    );
    await expect(ensureTourVan(client, "owner")).rejects.toThrow(
      "/admin/logistics (404)",
    );
  });

  it("does not accept a similar agent name after a silent refusal", async () => {
    const client = site(
      `<form action="${AGENTS}">${FORM_TOKEN}</form><a href="${AGENTS}/7">Tour Van 2</a>`,
      () => redirect(AGENTS),
    );
    await expect(ensureTourVan(client, "owner")).rejects.toThrow(
      "did not create Tour Van",
    );
  });

  it("adds only the owner, keeps other drivers and detects a lost edit", async () => {
    const client = createSiteClient(ORIGIN, async (request) => {
      const path = new URL(request.url).pathname;
      if (path === AGENTS)
        return htmlPage(`<a href="${AGENTS}/7">Tour Van</a>`);
      if (request.method === "GET") {
        return htmlPage(`<form action="${AGENTS}/7/edit">${FORM_TOKEN}
          <input name="name" value="Tour Van">
          <label><input checked name="userIds" type="checkbox" value="5"> Fred (agent)</label>
          <label><input name="userIds" type="checkbox" value="6"> MrXVan (owner)</label>
          <label><input name="userIds" type="checkbox" value="8"> Mr.Van (owner)</label>
        </form>`);
      }
      const body = new URLSearchParams(await request.text());
      expect(body.getAll("userIds")).toEqual(["5", "8"]);
      expect(body.get("name")).toBe("Tour Van");
      return redirect(`${AGENTS}/7`);
    });
    await expect(ensureTourVan(client, "Mr.Van")).rejects.toThrow(
      "did not assign the owner",
    );
    await expect(ensureTourVan(client, "Fred")).rejects.toThrow(
      "does not offer the owner",
    );
  });

  for (const [missing, html, reason] of [
    ["delivery controls", `<form action="${PATH}"></form>`, "field at"],
    ["selected agent", FORM.replace(" selected", ""), "No choice"],
    ["address", FORM.replace('name="address"', ""), "No address field"],
  ] as const) {
    it(`stops if the form has no ${missing}`, async () => {
      const client = site(html, () => redirect(PATH));
      await expect(assign(client)).rejects.toThrow(reason);
    });
  }

  for (const [name, response] of [
    ["a validation error", htmlPage("Invalid address", 400)],
    ["a redirect to login", redirect("/admin/login")],
  ] as const) {
    it(`rejects ${name} on the delivery form`, async () => {
      await expect(assign(site(FORM, () => response))).rejects.toThrow(
        `refused ${PATH}`,
      );
    });
  }

  it("keeps the address and pin and detects a save that changed nothing", async () => {
    const client = site(FORM, async (request) => {
      const body = new URLSearchParams(await request.text());
      expect(Object.fromEntries(body)).toEqual({
        address: "12 Hill & Dale",
        csrfToken: "t1",
        lat: "51.1",
        lng: "-1.2",
        logisticsEnd: "7",
        logisticsEndTime: "16:30",
        logisticsStart: "7",
        logisticsStartTime: "09:00",
      });
      return redirect(`${PATH}?form=attendee-logistics-form`);
    });
    await expect(assign(client)).rejects.toThrow("did not save Tour Van");
  });

  for (const [name, html] of [
    ["one agent", FORM.replace('selected value=""', 'selected value="9"')],
    ["one time", FORM.replace('Time" value=""', 'Time" value="11:00"')],
    [
      "separate agents",
      FORM.replace('type="checkbox"', 'type="checkbox" checked'),
    ],
  ] as const) {
    it(`keeps the operator's choice of ${name}`, async () => {
      const requests: string[] = [];
      const client = createSiteClient(ORIGIN, (request) => {
        // single-assignment-ignore: test records each request
        requests.push(request.method);
        return Promise.resolve(htmlPage(html));
      });
      await assign(client);
      expect(requests).toEqual(["GET"]);
    });
  }
});
