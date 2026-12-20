import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { followRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("test-utils/assertions", { db: true }, () => {
  it("followRedirectWithFlash works when response has no flash cookies", async () => {
    const response = new Response(null, {
      headers: { location: "/admin" },
      status: 303,
    });
    const result = await followRedirectWithFlash(response, (request) =>
      Promise.resolve(new Response(request.url)),
    );
    expect(await result.text()).toBe("http://localhost/admin");
  });
});
