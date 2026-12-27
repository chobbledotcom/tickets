import * as v from "valibot";
import { listingApiBody } from "#features/catalog-transfer/listing-api-body.ts";
import type { ListingData } from "#features/catalog-transfer/schema.ts";
import {
  type AdminApiTransport,
  adminApiChildCreate,
  adminApiList,
  adminApiListWithSchema,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiAttribute,
  type GroupRowSchema,
} from "#shared/admin-api-resources.ts";
import { matchKey } from "#shared/keys.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  CREATE_VERB,
  EMPTY_REPORT,
  IMPORT_ACTIONS,
  type ImportMode,
  type ImportReport,
  mergeReports,
  reportWithLine,
} from "./import-actions.ts";
import { writeOut } from "./io.ts";
import type { CatalogProduct } from "./product-catalog/parse.ts";
import {
  attributeVocabulary,
  type CatalogFiles,
  type CategoryEntry,
  catalogFiles,
  ensureConsistentAttributeSpellings,
  ensureUniqueTitles,
  type PlannedAttribute,
  readCategoryEntries,
  readProducts,
} from "./product-catalog.ts";
import {
  checkedListingData,
  ensureNamespaceFree,
  type ImportAction,
  type ImportFlags,
  type ImportPlan,
  listingData,
  matchedIds,
  optionKey,
  refuseChangedFile,
  resolveImportPlan,
  resolveOptionIds,
  storedTicketsId,
  withTicketsMeta,
} from "./product-plan.ts";

async function* runSequential<T, U>(
  items: readonly T[],
  fn: (item: T) => Promise<U>,
): AsyncGenerator<U> {
  for (const item of items) yield await fn(item);
}

const mapSequential = <T, U>(
  items: readonly T[],
  fn: (item: T) => Promise<U>,
): Promise<U[]> => Array.fromAsync(runSequential(items, fn));

/** The one existing entity whose folded name matches `wanted`, or undefined
 *  when none does. Two or more matches are the operator's to separate: the
 *  importer never picks one by API order. */
const uniqueByName = <T>(
  items: readonly T[],
  nameOf: (item: T) => string,
  wanted: string,
  message: (count: number) => string,
): T | undefined => {
  const matches = items.filter(
    (item) => matchKey(nameOf(item)) === matchKey(wanted),
  );
  if (matches.length > 1) throw new Error(message(matches.length));
  return matches[0];
};

/** One site record the import matches by name and creates when it is
 *  missing. */
type NamedStep<T> = {
  /** The error when several existing records share the name. */
  ambiguity: (count: number) => string;
  counter: keyof ImportReport["created"];
  /** Null in plan mode: the step only says what it would create. */
  create: (() => Promise<T>) | null;
  existing: readonly T[];
  name: string;
  nameOf: (item: T) => string;
  /** What the create line names in each mode, or null to say nothing. */
  subject: Readonly<Record<ImportMode, string | null>>;
};

/** The record of the step's name: the existing one, the one a real run
 *  creates, or null when plan mode would create it, since a plan
 *  writes nothing. The server folds
 *  case and trims names, so a record under another spelling is the same
 *  record, and a rerun never duplicates it. */
const ensureNamedOrNull = async <T>(
  step: NamedStep<T>,
): Promise<{ item: T | null; report: ImportReport }> => {
  const found = uniqueByName(
    step.existing,
    step.nameOf,
    step.name,
    step.ambiguity,
  );
  if (found !== undefined) return { item: found, report: EMPTY_REPORT };
  if (step.create === null) {
    return {
      item: null,
      report: reportWithLine(subjectLine("plan", step.subject.plan)),
    };
  }
  const created = await step.create();
  const createdReport = reportWithLine(subjectLine("run", step.subject.run));
  return {
    item: created,
    report: {
      ...createdReport,
      created: { ...createdReport.created, [step.counter]: 1 },
    },
  };
};

const subjectLine = (
  mode: ImportMode,
  subject: string | null,
): string | null =>
  subject === null ? null : `${CREATE_VERB[mode]} ${subject}`;

/** Add one option to a stored attribute and return it. */
const createOption = async (
  transport: AdminApiTransport,
  attribute: AdminApiAttribute,
  value: string,
): Promise<AdminApiAttribute["options"][number]> => {
  const created = await adminApiChildCreate(
    transport,
    ADMIN_API_RESOURCES.attributes,
    "options",
    attribute.id,
    { text: value },
  );
  return requireValue(
    created.attribute.options.find((item) => item.text === value),
    `Option '${value}' missing after create`,
  );
};

/** One attribute's values: reuse the stored options, create the missing ones
 * (or, in plan mode, only say what would happen). */
const syncAttributeOptions = async (
  transport: AdminApiTransport,
  name: string,
  values: readonly string[],
  attribute: AdminApiAttribute | null,
  mode: ImportMode,
): Promise<{
  entries: (readonly [string, number])[];
  report: ImportReport;
}> => {
  const results = await mapSequential(values, async (value) => {
    // Two options with one text inside one attribute are indistinguishable.
    const { item, report } = await ensureNamedOrNull({
      ambiguity: (count) =>
        `attribute '${name}' has ${count} options named '${value}'; delete all but one on the site and rerun`,
      counter: "options",
      create:
        mode === "plan" || attribute === null
          ? null
          : () => createOption(transport, attribute, value),
      existing: attribute === null ? [] : attribute.options,
      name: value,
      nameOf: (entry) => entry.text,
      subject: {
        plan: `attribute ${name}: ${value}`,
        run: `option ${name}: ${value}`,
      },
    });
    return { item, report, value };
  });
  return {
    entries: results.flatMap(({ item, value }) =>
      item === null ? [] : ([[optionKey(name, value), item.id]] as const),
    ),
    report: mergeReports(results.map(({ report }) => report)),
  };
};

/** The importer must know whether the site accepts attributes. */
const listingEntries = ADMIN_API_RESOURCES.listings.listSchema.entries;
const ImportListingsSchema = v.looseObject({
  ...listingEntries,
  features: v.required(listingEntries.features.wrapped, ["attributes"]),
});

/** The attribute step of a site that has attributes turned off: nothing is
 *  read or written. Null tells each listing body to leave the selection out. */
const skipAttributes = (
  planned: readonly PlannedAttribute[],
): { optionIds: null; report: ImportReport } => ({
  optionIds: null,
  report:
    planned.length > 0
      ? reportWithLine(
          `skipped ${planned.length} attributes: the attributes feature is off on the site`,
        )
      : EMPTY_REPORT,
});

/** Create the site's attributes and options; returns option id by attribute
 * value. */
const syncAttributes = async (
  transport: AdminApiTransport,
  planned: readonly PlannedAttribute[],
  mode: ImportMode,
): Promise<{ optionIds: Map<string, number>; report: ImportReport }> => {
  const existing = (
    await adminApiList(transport, ADMIN_API_RESOURCES.attributes)
  ).attributes;
  const results = await mapSequential(planned, async ({ name, values }) => {
    const attrResult = await ensureNamedOrNull({
      ambiguity: (count) =>
        `attribute '${name}' matches ${count} existing attributes; rename all but one on the site and rerun`,
      counter: "attributes",
      create:
        mode === "plan"
          ? null
          : async () =>
              (
                await adminApiWrite(
                  transport,
                  ADMIN_API_RESOURCES.attributes,
                  "create",
                  undefined,
                  { name },
                )
              ).attribute,
      existing,
      name,
      nameOf: (item) => item.name,
      // The options say what plan mode would create.
      subject: { plan: null, run: `attribute ${name}` },
    });
    const optionsResult = await syncAttributeOptions(
      transport,
      name,
      values,
      attrResult.item,
      mode,
    );
    return {
      entries: optionsResult.entries,
      report: mergeReports([attrResult.report, optionsResult.report]),
    };
  });
  return {
    optionIds: new Map(results.flatMap(({ entries }) => entries)),
    report: mergeReports(results.map(({ report }) => report)),
  };
};

type ImportGroup = Pick<
  v.InferOutput<typeof GroupRowSchema>,
  "id" | "is_package" | "name"
>;

/** Create the groups the categories need; returns group id by slug. The
 * category names arrive preflighted, so no file is read here, and the group
 * list arrives from the same snapshot the namespace preflight read. */
const syncGroups = async (
  transport: AdminApiTransport,
  existing: readonly ImportGroup[],
  entries: readonly CategoryEntry[],
  mode: ImportMode,
): Promise<{ groupIdsBySlug: Map<string, number>; report: ImportReport }> => {
  const results = await mapSequential(entries, async ({ name, slug }) => {
    const { item: group, report } = await ensureNamedOrNull({
      ambiguity: (count) =>
        `group '${name}' matches ${count} existing groups; rename all but one on the site and rerun`,
      counter: "groups",
      create:
        mode === "plan"
          ? null
          : async () =>
              (
                await adminApiWrite(
                  transport,
                  ADMIN_API_RESOURCES.groups,
                  "create",
                  undefined,
                  { description: `Hire products for ${name} events.`, name },
                )
              ).group,
      existing,
      name,
      nameOf: (item) => item.name,
      subject: { plan: `group ${name}`, run: `group ${name}` },
    });
    if (group === null) return { entry: null, report };
    // A package is a bookable bundle, not a category: attaching imported
    // products to it by name would change the package's contents.
    if (group.is_package) {
      throw new Error(
        `group '${name}' is a package; the catalog needs a separate category group; rename one and rerun`,
      );
    }
    return { entry: [slug, group.id] as const, report };
  });
  return {
    groupIdsBySlug: new Map(
      results.flatMap(({ entry }) => (entry === null ? [] : [entry])),
    ),
    report: mergeReports(results.map(({ report }) => report)),
  };
};

/** Import one product from its decided plan, then write the tickets ids into
 * the file so a rerun skips it. The text is the snapshot every decision read,
 * so a file an editor touches mid-run is stamped from the same content the
 * listing was written from. */
const importProduct = async <A extends ImportAction>(
  transport: AdminApiTransport,
  product: CatalogProduct,
  text: string,
  plan: ImportPlan<A>,
  files: CatalogFiles,
  listing: ListingData | null,
  optionIds: ReadonlyMap<string, number> | null,
  groupIdsBySlug: ReadonlyMap<string, number>,
  mode: ImportMode,
): Promise<ImportReport> => {
  const relative = `src/products/${product.filename}.md`;
  const file = await files.verify(`${files.root}/${relative}`);
  const row = IMPORT_ACTIONS[plan.action];
  const before = reportWithLine(row.line(mode, plan, product));
  if (row.save === null) return row.count(before);
  if (mode === "plan") return before;
  const body = listingApiBody(
    requireValue(listing, `no listing data for ${product.filename}`),
    {
      attributeOptionIds: resolveOptionIds(product, optionIds),
      groupIds: [...new Set(product.categories)].map((slug) =>
        requireValue(
          groupIdsBySlug.get(slug),
          `group '${slug}' has no id after the group sync`,
        ),
      ),
    },
  );
  const saved = await row.save.write(transport, plan, body);
  const afterWrite = mergeReports([
    row.count(before),
    reportWithLine(row.save.done(product, saved)),
  ]);
  refuseChangedFile(
    file,
    text,
    await files.read(`${files.root}/${relative}`),
    saved.listing.id,
  );
  await Deno.writeTextFile(
    file,
    withTicketsMeta(text, {
      id: saved.listing.id,
      slug: saved.listing.slug,
    }),
  );
  return { ...afterWrite, filesUpdated: afterWrite.filesUpdated + 1 };
};

/** One import run against one API client: read the catalog, plan, sync, and
 *  report. Split from the entry point so tests can run it against a stubbed
 *  client. */
export const runImport = async (
  flags: ImportFlags & { dir: string },
  transport: AdminApiTransport,
): Promise<ImportReport> => {
  const mode: ImportMode = flags.plan ? "plan" : "run";
  const files = await catalogFiles(flags.dir);
  const catalog = await readProducts(files, `${flags.dir}/src/products`);
  ensureUniqueTitles(catalog.map(({ product }) => product));
  // The category titles must be the catalog's own before the import reads
  // anything from the site, so they resolve here; only the active products'
  // titles sync after the reads.
  await readCategoryEntries(
    files,
    `${flags.dir}/src/categories`,
    catalog.flatMap(({ product }) => product.categories),
  );
  const { features, listings: existing } = await adminApiListWithSchema(
    transport,
    ADMIN_API_RESOURCES.listings,
    ImportListingsSchema,
  );
  const existingGroups = (
    await adminApiList(transport, ADMIN_API_RESOURCES.groups)
  ).groups;
  // Every plan is decided before the first write: only products that will be
  // created or updated drive the attribute, option, and group syncs, so a
  // rerun cannot leave site records behind for products it then skips.
  const plans = new Map<string, ImportPlan>(
    catalog.map(({ product, text }) => {
      const storedId = storedTicketsId(product.filename, text);
      return [
        product.filename,
        resolveImportPlan(
          storedId === null
            ? null
            : {
                filename: product.filename,
                id: storedId,
                title: product.title,
              },
          matchedIds(product.title, existing),
          flags.update,
          existing,
        ),
      ];
    }),
  );
  const active = catalog.filter(
    ({ product }) =>
      IMPORT_ACTIONS[plans.get(product.filename)!.action].save !== null,
  );
  // Every listing the run will write is built and checked before the first
  // write: a product the admin importer refuses must not leave attributes,
  // options, or groups behind.
  const listingByFilename = new Map<string, ListingData>(
    active.map(({ product }) => [
      product.filename,
      checkedListingData(product.filename, listingData(product)),
    ]),
  );
  // Preflighted before syncAttributes: the names must exist before the
  // import changes anything on the site.
  const categoryEntries = await readCategoryEntries(
    files,
    `${flags.dir}/src/categories`,
    [...new Set(active.flatMap(({ product }) => product.categories))],
  );
  // Both preflights read nothing but the two name snapshots, and both must
  // pass before the first write: a refusal here leaves the site untouched.
  ensureNamespaceFree(
    active.map(({ product }) => product),
    categoryEntries,
    existing,
    existingGroups,
  );
  ensureConsistentAttributeSpellings(active.map(({ product }) => product));
  const vocabulary = attributeVocabulary(active.map(({ product }) => product));
  const attributesResult = features.attributes
    ? await syncAttributes(transport, vocabulary, mode)
    : skipAttributes(vocabulary);
  const groupsResult = await syncGroups(
    transport,
    existingGroups,
    categoryEntries,
    mode,
  );
  const productReports = await mapSequential(catalog, ({ product, text }) =>
    importProduct(
      transport,
      product,
      text,
      plans.get(product.filename)!,
      files,
      listingByFilename.get(product.filename) ?? null,
      attributesResult.optionIds,
      groupsResult.groupIdsBySlug,
      mode,
    ),
  );
  const report = mergeReports([
    attributesResult.report,
    groupsResult.report,
    ...productReports,
  ]);

  await writeOut(
    `${JSON.stringify({
      conflicts: report.conflicts,
      created: report.created,
      filesUpdated: report.filesUpdated,
      lines: report.lines,
      plan: flags.plan,
      skipped: report.skipped,
      updated: report.updated,
    })}\n`,
  );
  return report;
};
