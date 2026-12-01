# Etsy listing import

Scrape an Etsy shop through Apify and import its listings into a Tickets site.
The site keeps each Etsy listing id in an External Source named `Etsy`.

The tool writes only listings, listing prices, images, and External Source
links. It never changes an existing listing name, description, visibility, or
attribute links.

Before the first write, the import reads every link in the Etsy source. An
incoming Etsy id with a link updates its listing. It never creates a second
copy for an id that the site already holds.

## Setup

Set these values in the repository `.env` file:

- `API_HOSTNAME` or `BASE_URL`: the Tickets site address.
- `API_KEY`: the site admin API key.
- `APIFY_TOKEN` or `APIFY_API_TOKEN`: the Apify token.

The site must have the External sources feature on. If the feature is off, the
command stops before it writes.

## Scrape

```sh
deno task etsy:scrape --shop https://www.etsy.com/shop/example
```

The default snapshot is `.scratch/etsy-apify.json`. Use `--out` to write
another path. The scrape writes the whole snapshot, or no snapshot.

The command reads the `epctex/etsy-scraper` actor with a residential proxy. It
reads the site currency and adds `?currency=<code>` to the shop URL. The actor
has no currency input, so its prices can still use another currency. The
`etsy:prices` command replaces those prices. Use `--country` to set the proxy
country. Use `--max-items` and `--end-page` to bound the run.

## Import

```sh
deno task etsy:import --snapshot .scratch/etsy-apify.json --plan
deno task etsy:import --snapshot .scratch/etsy-apify.json
```

The `--plan` run writes nothing. It prints the decision for each Etsy listing.

The import uses these rules:

1. An existing Etsy link names the listing.
2. `--link <etsy-id>=<listing-id>` names the listing by hand.
3. One exact folded name match links the listing.
4. One fuzzy match at or above `--min-score` links the listing. The default
   score is `0.7`. Use `--no-fuzzy` to turn this rule off.
5. No match creates a hidden listing.

Two equal matches stop the row. Use `--link` to name the listing.

A new listing takes the first Etsy title segment as its name. It takes the Etsy
description. It has price `0` when the snapshot has no price in the site
currency.

An existing listing takes the snapshot price only when its currency matches the
site currency. A price in another currency leaves the stored price alone and the
report says `price_pending`. Use `--currency` only to override the site currency
for a snapshot from another site.

Images use the name `etsy-<etsy-id>-<position>`. A rerun reuses an image with
that name. The import links the image to the listing and leaves its other
links in place. A new image takes the next place in the listing image order.

## Prices

```sh
deno task etsy:prices --plan
deno task etsy:prices
```

Run this after the import. It reads every listing linked to the Etsy source and
asks the `parsebird/etsy-scraper` actor for the buyer-facing price. The default
currency is the site currency and the default country is `GB`. Use
`--currency` and `--country` to override them.

The command writes the VAT-inclusive amount that Etsy shows a buyer in that
country. It updates every linked listing in one run. `--plan` writes nothing.
The actor charges for each listing it reads.

The discovery snapshot is not the authority for prices. `etsy:prices` is.

## Report

The import prints one JSON report. The report holds every row result and a
summary. A row fault does not stop the other rows. The command exits `1` when a
row has a fault.

## Limits

This tool does not port the Southport catalogue extractor, the payload builder,
the page and review content, or the Southport `Range` attribute rule.
