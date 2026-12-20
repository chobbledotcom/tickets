import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { loggedIn, refusedPage } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const TYPED = "Remember this description";
const REFUSAL = "Group Name is required";

/** The owner sends the new group form with a description and no name. */
const sendWithoutName = (app: App) =>
  app.submit(
    "/admin/groups/new",
    { description: TYPED, name: "" },
    "/admin/groups",
  );

describeWithEnv("a form that the site refuses", { db: true }, () => {
  it("the refusal shows the reason and the text that the owner typed", async () => {
    const app = await loggedIn();
    const page = refusedPage(await sendWithoutName(app));
    expect(page.html).toContain(REFUSAL);
    expect(page.html).toContain(TYPED);
  });

  it("a second visit with the same cookies shows neither the error nor the typed text", async () => {
    const app = await loggedIn();
    const sent = await sendWithoutName(app);
    const again = createApp(inProcess, app.cookieHeader());
    expect(refusedPage(sent).html).toContain(TYPED);

    const second = await again.get("/admin/groups/new");
    expect(second.status).toBe(200);
    expect(second.html).not.toContain(REFUSAL);
    expect(second.html).not.toContain(TYPED);
  });
});
