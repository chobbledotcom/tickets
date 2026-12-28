// effects: pure
/**
 * Admin guide — Import & Export (catalog transfer) section.
 *
 * The JSON examples are the schema-derived constants from
 * `#features/catalog-transfer/example.ts`. They match the shape the real
 * exporter produces and the real importer accepts, so the guide never drifts
 * from the format. Import and export share one format, so one pair of examples
 * documents both directions.
 */

import {
  CATALOG_BUNDLE_EXAMPLE_JSON,
  CATALOG_GROUP_EXAMPLE_JSON,
  CATALOG_LISTING_EXAMPLE_JSON,
} from "#features/catalog-transfer/example.ts";
import { t } from "#i18n";
import { ExampleCode } from "#templates/components/code-block.tsx";
import { sectionHeading } from "./anchors.ts";
import { custom, type GuideSection } from "./components.tsx";

export const importExportSections = (): GuideSection[] => [
  {
    entries: [
      "what_is_catalog_transfer",
      "how_do_i_export_catalog",
      "how_do_i_import_catalog",
      "how_do_i_import_bundle",
      "what_is_in_catalog_file",
      custom(
        "catalog_json_shape",
        <>
          <p>
            One shared shape covers both directions — the file you download on
            export is exactly what an import accepts. The top-level{" "}
            <code>kind</code> is either <code>"listing"</code>,{" "}
            <code>"group"</code>, or <code>"bundle"</code>, and{" "}
            <code>version</code> stops a file from a different version loading
            wrongly. Prices are whole numbers in the smallest currency unit
            (pence for GBP, cents for USD).
          </p>
          <p>
            <strong>A listing</strong> — its own fields plus the groups it
            belongs to, each named and carrying any package price and quantity.
            The <code>parents</code> list names the listings this one is offered
            under as an add-on. It is empty here, because a package member
            cannot also be an add-on child:
          </p>
          <pre>
            <code>{CATALOG_LISTING_EXAMPLE_JSON}</code>
          </pre>
          <ExampleCode
            code={CATALOG_GROUP_EXAMPLE_JSON}
            label={
              <>
                A group — its own fields plus its member listings (by name),
                each carrying its package price, quantity, and per-day
                overrides:
              </>
            }
          />
          <p>
            Every optional field can be omitted — the importing site fills in
            its own defaults. Only <code>name</code> (and a listing's{" "}
            <code>maxAttendees</code>) are always required.
          </p>
        </>,
      ),
      custom(
        "catalog_bundle_shape",
        <>
          <p>
            A <code>bundle</code> holds many listings and groups in one file.
            The <code>version</code> sits at the top, once. Every name inside
            the document resolves there first, so the file can create a whole
            subtree the site does not hold yet. The import is one transaction:
            nothing is created when one item fails, and the message names each
            failing item and its field.
          </p>
          <ExampleCode
            code={CATALOG_BUNDLE_EXAMPLE_JSON}
            label={t("guide.p.bundle_example_label")}
          />
        </>,
      ),
    ],
    ...sectionHeading("import-export"),
  },
];
