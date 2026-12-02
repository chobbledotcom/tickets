/** The admin API transport over fetch. Fetch carries large image bodies
 *  without the command line's argument limit. */

import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import type { CliConfig } from "./config.ts";

/** The answer body: the parsed JSON, or the text when the body is not JSON.
 *  The client names a malformed success body. */
const bodyOf = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/** The fetch transport: the auth header and the JSON body in, the parsed
 *  body and the status out. */
export const fetchTransport =
  (config: CliConfig): AdminApiTransport =>
  async ({ body, method, path }) => {
    const response = await fetch(`${config.apiHostname}${path}`, {
      headers: new Headers({
        Accept: "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      }),
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { data: bodyOf(await response.text()), status: response.status };
  };
