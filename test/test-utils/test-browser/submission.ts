import type { SelectedForm } from "#test-utils/test-browser/pressing.ts";

/** A file upload or a multipart form needs a browser-generated boundary. */
export const postForm = (
  selected: SelectedForm,
  params: URLSearchParams,
  upload?: readonly [string, File],
): RequestInit => {
  const encoding =
    selected.button?.getAttribute("formenctype") ??
    selected.form.getAttribute("enctype");
  if (upload || encoding === "multipart/form-data") {
    const body = new FormData();
    for (const [name, value] of params) body.append(name, value);
    if (upload) body.append(...upload);
    return { body, method: "POST" };
  }
  return {
    body: params.toString(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
  };
};
