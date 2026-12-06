import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { fetchTransport } from "#cli/fetch-transport.ts";
import { answer } from "#test/scripts/importers/transport-support.ts";
import { requestLines, stubFetch } from "#test-utils/fetch-stub.ts";

test("posts authenticated JSON to the admin API and returns the result", async () => {
  const body = {
    name: "Facebook reviews",
    url_pattern: "https://www.facebook.com/example/reviews/",
  };
  const created = { id: 7, ...body };
  using requests = stubFetch(answer(created));
  const send = fetchTransport({
    apiHostname: "https://tickets.example",
    apiKey: "tickets-key",
  });

  const path = "/api/admin/external-sources";
  expect(await send({ body, method: "POST", path })).toEqual({
    data: created,
    status: 201,
  });
  expect(requestLines(requests)).toEqual([
    `POST https://tickets.example${path}`,
  ]);
  const init = requests.calls[0]?.args[1];
  const headers = new Headers(init?.headers);
  expect(headers.get("Authorization")).toBe("Bearer tickets-key");
  expect(headers.get("Content-Type")).toBe("application/json");
  expect(JSON.parse(String(init?.body))).toEqual(body);
});
