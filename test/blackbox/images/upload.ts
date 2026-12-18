import type { App, Page } from "#test/blackbox/driver.ts";
import { makeTestPng } from "#test-utils/test-image.ts";

export const uploadMultipart = async (
  app: App,
  path: string,
  csrfToken: string,
  name: string,
): Promise<Page> => {
  const form = new FormData();
  form.append("csrfToken", csrfToken);
  form.append("name", name);
  form.append("altText", `Alt ${name}`);
  form.append(
    "image",
    new File([new Uint8Array(await makeTestPng(80, 60))], `${name}.png`, {
      type: "image/png",
    }),
  );
  return app.postMultipart(path, form);
};
