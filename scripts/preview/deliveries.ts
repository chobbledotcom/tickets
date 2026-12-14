import { escapeHtml } from "#jsx/escape-html.ts";
import {
  formEntriesOrNull,
  type Page,
  type SiteClient,
} from "#scripts/preview/site-client.ts";
import { decodeHtmlEntities } from "#shared/html-entities.ts";
import { escapeRegExp } from "#shared/regexp.ts";
import { requireValue } from "#shared/required-value.ts";

const AGENTS = "/admin/logistics";
const VAN = "Tour Van";
const VAN_LINK = new RegExp(
  `<a\\b[^>]*\\shref="${AGENTS}/(\\d+)"[^>]*>${VAN}</a>`,
);

const readPage = async (client: SiteClient, path: string): Promise<string> => {
  const { html, status } = await client.get(path);
  if (status !== 200) throw new Error(`Cannot open ${path} (${status}).`);
  return html;
};

/** Read the stored values, not the submitted values on an error page. */
const afterSave = (
  client: SiteClient,
  path: string,
  { location, status }: Page,
): Promise<string> => {
  const target = location?.split(/[?#]/, 1)[0];
  if (status !== 302 || target !== path) {
    throw new Error(`The site refused ${path} (${status}).`);
  }
  return readPage(client, path);
};

const inputs = (html: string, action: string) =>
  requireValue(formEntriesOrNull(html, action), `No form for ${action}.`);

/** The run sheet only shows the vans that the signed-in user drives. */
const assignOwner = async (
  client: SiteClient,
  id: number,
  username: string,
) => {
  const path = `${AGENTS}/${id}`;
  const action = `${path}/edit`;
  const html = await readPage(client, path);
  const owner = escapeRegExp(escapeHtml(username));
  const checkbox = new RegExp(
    `<input\\b[^>]*\\sname="userIds"[^>]*\\svalue="(\\d+)"[^>]*> ${owner} \\(owner\\)</label>`,
  );
  const ownerId = requireValue(
    html.match(checkbox)?.[1],
    `${path} does not offer the owner as a driver.`,
  );
  const drivers = (page: string) =>
    new URLSearchParams(inputs(page, action)).getAll("userIds");
  const existing = drivers(html);
  if (existing.includes(ownerId)) return;
  const sent = await client.submitHtml(html, {}, action, ["userIds", ownerId]);
  const page = await afterSave(client, path, sent);
  const saved = new Set(drivers(page));
  if (![...existing, ownerId].every((userId) => saved.has(userId))) {
    throw new Error(`The site did not assign the owner to ${VAN}.`);
  }
};

const tourVanId = async (client: SiteClient): Promise<number> => {
  const html = await readPage(client, AGENTS);
  const link = html.match(VAN_LINK);
  if (link) return Number(link[1]);
  const sent = await client.submitHtml(html, { name: VAN }, AGENTS);
  const saved = await afterSave(client, AGENTS, sent);
  const van = requireValue(
    saved.match(VAN_LINK),
    `The site did not create ${VAN}.`,
  );
  return Number(van[1]);
};

export const ensureTourVan = async (
  client: SiteClient,
  username: string,
): Promise<number> => {
  const id = await tourVanId(client);
  await assignOwner(client, id, username);
  return id;
};

/** The form client reads inputs. The agent choices are selects. */
const deliveryFields = (html: string, path: string) => {
  const agents = html.matchAll(
    /<select\b[^>]*\sname="(logistics(?:Start|End)\d*)"[^>]*>[\s\S]*?<\/select>/g,
  );
  const choices = Array.from(agents, (select) => {
    const name = requireValue(select[1], `No agent field name at ${path}.`);
    const value = select[0].match(/<option selected value="(\d*)"/)?.[1];
    const agent = requireValue(value, `No choice for ${name} at ${path}.`);
    return [name, agent] as const;
  });
  return new Map([...inputs(html, path), ...choices]);
};

export const assignTourVan = async (
  client: SiteClient,
  vanId: number,
  attendeeId: number,
  start: string,
  end: string,
): Promise<void> => {
  const path = `/admin/attendees/${attendeeId}/logistics`;
  const html = await readPage(client, path);
  const current = deliveryFields(html, path);
  const fields = {
    logisticsEnd: String(vanId),
    logisticsEndTime: end,
    logisticsStart: String(vanId),
    logisticsStartTime: start,
  };
  for (const name of Object.keys(fields)) {
    requireValue(current.get(name), `No ${name} field at ${path}.`);
  }
  // Keep even a partial plan or a choice of separate agents per listing.
  for (const [name, value] of current) {
    if (value && /^(splitLogisticsAgents|logistics(Start|End))/.test(name)) {
      return;
    }
  }
  const address = requireValue(
    html.match(
      /<textarea\b[^>]*\sname="address"[^>]*>\n?([\s\S]*?)<\/textarea>/,
    )?.[1],
    `No address field at ${path}.`,
  );
  const sent = await client.submitHtml(
    html,
    { ...fields, address: decodeHtmlEntities(address) },
    path,
  );
  const saved = deliveryFields(await afterSave(client, path, sent), path);
  if (
    Object.entries(fields).some(([name, value]) => saved.get(name) !== value)
  ) {
    throw new Error(`The site did not save ${VAN} at ${path}.`);
  }
};
