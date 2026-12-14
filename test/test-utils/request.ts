import {
  appendTestFormValues,
  type TestFormValues,
} from "#test-utils/form-values.ts";

export const mockRequestWithHost = (
  path: string,
  host: string,
  options: RequestInit = {},
): Request => {
  const headers = new Headers(options.headers);
  headers.set("host", host);
  return new Request(`http://${host}${path}`, { ...options, headers });
};

export const mockRequest = (path: string, options: RequestInit = {}): Request =>
  mockRequestWithHost(path, "localhost", options);

/** A form-encoded request body, the one place test form values become a
 *  urlencoded string. */
const formBody = (data: TestFormValues): string => {
  const params = new URLSearchParams();
  appendTestFormValues(params, data);
  return params.toString();
};

export const mockFormRequest = (
  path: string,
  data: TestFormValues = {},
  cookie?: string,
  method = "POST",
): Request =>
  mockRequest(path, {
    body: formBody(data),
    headers: {
      ...(cookie ? { cookie } : {}),
      "content-type": "application/x-www-form-urlencoded",
    },
    method,
  });

/** Build a JSON API `Request` (no auth) for passing to `handleRequest`. */
export const jsonRequest = (
  path: string,
  options: { method?: string; body?: Record<string, unknown> | undefined } = {},
): Request => {
  const { method = "GET", body } = options;
  return mockRequest(path, {
    ...(body
      ? {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }
      : {}),
    method,
  });
};

export const mockMultipartRequest = (
  path: string,
  data: TestFormValues = {},
  cookie?: string,
  file?: {
    name: string;
    fieldName: string;
    data: Uint8Array;
    contentType: string;
  },
): Request => {
  const formData = new FormData();
  appendTestFormValues(formData, data);
  if (file) {
    const blob = new Blob([new Uint8Array(file.data)], {
      type: file.contentType,
    });
    formData.append(file.fieldName, blob, file.name);
  }
  return mockRequest(path, {
    body: formData,
    ...(cookie ? { headers: { cookie } } : {}),
    method: "POST",
  });
};

export const mockWebhookRequest = (
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Request =>
  new Request("http://localhost/payment/webhook", {
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      host: "localhost",
      ...headers,
    },
    method: "POST",
  });

export const mockSetupFormRequest = (
  data: Record<string, string>,
  csrfToken: string,
): Request =>
  mockFormRequest("/setup", {
    acceptAgreement: "yes",
    ...data,
    csrfToken,
  });

export const mockTicketFormRequest = (
  slug: string,
  data: Record<string, string>,
  csrfToken: string,
): Request =>
  mockFormRequest(`/ticket/${slug}`, {
    ...data,
    csrfToken,
  });
