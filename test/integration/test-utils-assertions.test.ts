import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { followRedirectWithFlash } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("test-utils/assertions", { db: true }, () => {
  test("followRedirectWithFlash works when response has no flash cookies", async () => {
    const response = new Response(null, {
      headers: { location: "/admin" },
      status: 302,
    });
    const result = await followRedirectWithFlash(response, (request) =>
      Promise.resolve(new Response(request.url)),
    );
    expect(await result.text()).toBe("http://localhost/admin");
  });
});
