# Chobble Tickets

Chobble Tickets is a reservation system that runs on Bunny Edge Scripting (or
any Deno environment) with libsql, which encrypts all PII at rest and handles
free and paid listings with Stripe, Square, or SumUp.

It is developed by [Chobble CIC](https://www.chobble.com) - a community interest
company, which means the assets are locked to the community and cannot be sold
off.

**Website**: [tickets.chobble.com](https://tickets.chobble.com)

This is not "open core" - every feature is available under
[AGPL-3.0-only](LICENSE) with no proprietary add-ons. If you prefer not to host
it yourself, I offer hosted instances at
[tix.chobble.com](https://tix.chobble.com/ticket/register) for £5/month or
£50/year.

---

## Deploy on Bunny Edge Scripting

This is the recommended way to deploy it. Fork the repo, connect it to Bunny,
and deploy via GitHub Actions - you can pull in upstream changes and push your
own customisations on your own schedule.

The [deploy workflows](#cache-policy-on-site-upgrades) check and apply the cache policy on each upgrade.
If Bunny forces HTML into the cache, [disable the override and clear old entries](#check-or-repair-a-site-manually) first.

1. **Fork or clone** this repository
2. **Create a Bunny Database** in the
   [Bunny dashboard](https://dash.bunny.net) - note the database URL and token
3. **Create a Bunny Edge Script** using your repository as the linked source
4. **Add secrets** to the script in the Bunny dashboard:

   | Secret               | Description                              |
   | -------------------- | ---------------------------------------- |
   | `DB_URL`             | Your Bunny database URL                  |
   | `DB_TOKEN`           | Your Bunny database auth token           |
   | `DB_ENCRYPTION_KEY`  | 32-byte base64-encoded AES-256 key       |
   | `SCHEDULED_TASK_KEY` | Unique 32-byte base64url maintenance key |

5. **Add GitHub Actions secrets** to your repository: `BUNNY_SCRIPT_ID` and
   `BUNNY_ACCESS_KEY`

Pushes to `main` trigger the deploy workflow automatically. The database schema
auto-migrates on first request. Visit `/setup/` to set your admin password and
currency.

For image uploads, also add `STORAGE_ZONE_NAME` and `STORAGE_ZONE_KEY` as Bunny
secrets. Configure an external monitor using the
[scheduled maintenance guide](docs/scheduled-maintenance.md). See the
[CONFIG_KEYS reference](https://chobbledotcom.github.io/tickets/doc.ts/~/CONFIG_KEYS.html)
for all optional variables.

### Cache public pages on Bunny

Anonymous public pages and feeds send an `ETag`. After expiry, a matching tag
costs one primary database read instead of a full render. Maintenance can add
work when due. A write, a change to `I18N_REPLACEMENTS`, or a registration deadline can expire the tag.
The browser must revalidate public pages. For requests with cookies, Bunny skips the shared cache.
The browser can still reuse immutable files such as the versioned stylesheet.
The CDN can reuse a fresh response for up to one minute.
On a cache hit, Bunny can answer without the script. After expiry, Bunny can
send the stored ETag to the script. On a cold miss, Bunny does not forward the
visitor's `If-None-Match` header. That request needs a render.

#### Cache policy on site upgrades

The staging, production and client workflows check the linked pull zone before
they put the site in update mode. They install the privacy rules and cache-key
settings before code upload, while they keep HTML caching off. After the new
build answers, they check the zone again and enable HTML caching before they
lift update mode. They save only missing or changed rules and send only changed
zone settings. If the policy already matches, they send no cache writes.

Each deploy workflow runs one deploy at a time per target. If Bunny rejects a
cache change, the deploy continues with a warning in two cases:

- The shared cache is off. No active rule or browser setting forces a cache lifetime.
- The privacy rules and settings are in place. Only cache activation failed.

The next deploy tries the missing changes again. All other cache failures stop
the deploy. If the deploy stops after publication, the site stays in update mode.
Check the site with the command below. Fix the cause and repeat the deploy.

#### Check or repair a site manually

Set `BUNNY_ACCESS_KEY` for the site's Bunny account in `.env` or the environment.
Do not put the key on the command line.

1. Run `deno task cache:site <script-id>`. This dry run makes no changes.
2. Check the reported hostname and pull zone ID against the site in Bunny.
3. If the zone forces HTML into the cache, set **Cache expiration time** to **Override: do not cache**.
   Check for **Edge Rules** that force a lifetime for HTML, even with Smart Cache on.
   Disable those overrides. [Clear old cache entries](https://bunny.net/docs/cdn/purge-cache) and wait for the purge to finish.
   Repeat the dry run.
4. If a workflow stopped, repeat the deploy. The workflow applies the policy for you.
5. For a manual repair, first confirm that the site serves the build with public page ETags.
   Run `deno task cache:site <script-id> --apply <reported-hostname>` for that site only.

The command installs rules that bypass private requests before it enables HTML caching.
It does not change the database, upload code, or purge a cache.
The command cannot check that you cleared old entries.
If it reports a rule conflict, review that rule before you change the zone.
Preview deploys and new built sites apply the same policy automatically.

To pause HTML caching between deploys, set **Cache expiration time** to **Override: do not cache**.
Keep the privacy rules in place. The next deploy workflow run sets the pull zone back to **Respect origin Cache-Control**.

#### Manual configuration

Use manual setup only on a pull zone that the deploy workflows and `deno task cache:site` do not manage.
Active unmanaged Edge Rules stop later deploy workflows until you disable them.

Before you enable shared HTML caching on an unmanaged pull zone:

1. Leave **Run script before cache** off.
2. Set **Cache expiration time** and **Browser cache expiration time** to **Respect origin Cache-Control**. Do not force a lifetime for HTML.
3. Turn **Disable Cookies** and **Cache Error Responses** off.
4. Enable **Requested Hostname**, **Forward Host Header**, and **URL Query String**.
5. Vary the cache by `Accept-Language`, `Cookie`, `Authorization`, and `Proxy-Authorization`. Bypass requests with `Cookie`, `Authorization`, or `Proxy-Authorization`.
6. Keep stale delivery off. Cache only responses that the origin marks `public`. Never override `private` or `no-store`.

[Smart Cache](https://bunny.net/docs/cdn/smart-cache) excludes HTML and XML.
Leave it on until you configure the [cache variants](https://bunny.net/docs/cdn/vary-cache) above.
If your zone cannot enforce these rules, leave Smart Cache on.
Otherwise, disable Smart Cache and test the rules on a preview site.
Request the same anonymous page twice. Check for `CDN-Cache: HIT` on the second
request. Repeat with a cookie. The request with a cookie must bypass the cached page.

---

## Features

### Listings

- Standard listings (fixed capacity) and daily listings (per-date capacity with
  calendar picker)
- Listing groups for organising related listings together
- Optional listing date and location fields, displayed on the ticket page
- Configurable contact fields: email, phone, postal address (any combination)
- Special instructions field for attendee notes
- Terms and conditions - set globally in settings, attendees must agree before
  booking
- Capacity limits, max tickets per purchase, registration deadlines
- Multi-listing booking - combine listings in one URL
  (`/ticket/listing1+listing2`), one form, one checkout
- Multi-booking link builder on the dashboard for generating combined-listing
  URLs
- Listing QR code SVG (`/ticket/:slug/qr`) for posters and printed materials
- Embeddable via iframe with configurable CSP frame-ancestors
- Custom thank-you URL or default confirmation page
- Non-transferable tickets - per-listing toggle requiring ID verification at
  check-in
- Listing image and file attachment uploads (encrypted, stored on Bunny CDN)
- Manual attendee creation from the admin listing page (walk-ins, comps)

### Payments

- Stripe, Square, and SumUp, with a provider interface so adding others is
  straightforward
- Enter your API key in admin settings and the webhook endpoint configures
  itself
- Checkout sessions with metadata, webhook-driven attendee creation
- Configurable booking fee added to each transaction
- "Pay what you want" pricing with optional minimum and maximum
- Deposits / partial payments: take a flat, percentage, or per-item amount up
  front and track the rest as owed
- Self-service balance payment: attendees get a signed, PII-free `/pay/:token`
  link to pay off what they owe, no login
- With no provider configured, paid bookings are still accepted and recorded as
  a balance owed
- Automatic refund if capacity exceeded after payment or listing price changes
  during checkout
- Admin-issued full refunds for individual attendees or all attendees in bulk

### Tax

- Owners select No tax, Add tax to listed prices, or Listed prices include tax.
  Rates support two decimal places. A rate of 0% is valid.
- Tax applies after surcharges and discounts. Booking fees remain outside tax.
- Each booking stores its original price basis and tax policy. A settings edit
  does not change money on past bookings.
- An explicit attendee save applies the current policy to the original basis.
  The form shows the tax and balance before and after the save.
- A save adds ledger corrections. It does not take or return money. A negative
  balance means that the attendee has credit.
- Percentage deposits use the total with tax. Fixed and per-item deposits keep
  their stated amounts. Balance payments do not add tax again.
- Signed checkout metadata retains the charged policy. Old signed sessions
  without a tax policy remain untaxed.
- Refunds reverse the original entries and every tax correction. The existing
  review rules still apply to unsettled payments and operator money.

Direct TypeScript tests check VAT, not an Apalache model.
[`ledger.test.ts`](test/shared/tax/ledger.test.ts) compares selected bills with
exact integer calculations. It also checks changes to charges, policy changes and refunds.
The [refund tests](test/shared/refund-ledger/plan/) check reversals and replay.
These examples do not establish legal tax compliance.

### Check-in

- Each ticket gets a unique URL (`/t/:token`) with a QR code
- Staff scan QR to reach check-in page, toggle check-in/out
- Built-in QR scanner - open from a listing page, uses device camera,
  check-in-only (no accidental check-outs)
- ID verification prompt for non-transferable listings before completing
  check-in
- Cross-listing detection: scanner warns if a ticket belongs to a different
  listing
- Multi-ticket view for multi-listing bookings (`/t/token1+token2`)

### Wallet passes

- Apple Wallet: generates `.pkpass` files with listing details and barcode
- Web service API for automatic Apple pass updates (follows the Apple Wallet
  spec)
- Google Wallet: inline RS256-signed "Add to Google Wallet" save links
- Configurable via admin settings or environment variables

### Localisation

- ICU MessageFormat copy with locale picked from the `Accept-Language` header
- Rebrand layer (`I18N_REPLACEMENTS`): substring replacements (for example
  `ticket|booking`) that rewrite copy without touching HTML, links, or
  interpolated values, applied once at load

### Admin

- Listing CRUD, duplicate, deactivate/reactivate, delete (requires typing
  listing name)
- Calendar view for daily listings with per-date attendee counts
- Attendee list with date filtering (daily listings), check-in status filtering
- Attendee editing - update name, contact details, quantity, or reassign to a
  different listing
- CSV export (respects active filters)
- Per-listing and global activity log (creation, updates, check-ins, exports,
  refunds, deletions)
- Holiday/blackout date management for daily listings
- Multi-user with graded roles: owners invite managers (full back office) via
  time-limited links (7-day expiry), plus a content-only `editor` (edits
  listings/site but holds no data key, so attendee PII stays undecryptable), a
  delivery `agent` (locked to its own run sheet), and a door-only `scanner`
  (checks people in and out, sees the doors page only)
- Session management: view active sessions, kill all others
- Attendee merge: deduplicate records with a review-then-apply diff that
  repoints ledger entries and posts write-off adjustments so balances stay
  correct
- Contact history per email/phone: last-contacted, visit/booking counts, and an
  owner-encrypted private note, keyed by a blind HMAC index
- Bulk email: compose/preview/send to filtered attendee groups with reusable
  subject/body templates (encrypted under the owner key). Recipients get
  one-click unsubscribe / resubscribe / erase links
- Catalog import/export: export any listing or group as portable JSON and
  re-import it to move a catalog between sites
- Settings: payment provider config, email templates, custom domain, embed host
  restrictions, terms and conditions, password change
- Privacy tools (`/admin/privacy`): plain-language data-minimisation guidance,
  automatic/manual purging of orphaned attendee records, and GDPR erasure of a
  contact's recognition record by email or phone
- Demo mode (`DEMO_MODE=true`): replaces all user-entered text with generated
  sample data so demos hold no real PII
- Branding: custom header image, website title, theme colours
- Built-in admin guide (`/admin/guide`) with FAQ for all features
- Ntfy error notifications for production monitoring (optional: sends domain +
  error code only, never PII)

### Logistics

- Optional postcode/address lookup on booking and admin forms, via a same-origin
  proxy that keeps the provider key server-side, caches results encrypted, and
  rate-limits anonymous use. The provider is pluggable
- Drop-off and collection dates per booking (collection on the last booked day)
- Van/agent allocations: assign a drop-off and collection agent per booking,
  filter the calendar by agent
- Delivery driver login (`agent` role): an auto-generated run sheet of today's
  and tomorrow's drop-offs and collections with per-leg done toggles, walled off
  from the rest of admin

### Multi-site hosting

- One-click site builder: provision a new tenant on Bunny Edge or Deno Deploy,
  auto-creating its database and its own encryption key
- Sell sites as products: buying a "site" listing auto-provisions and assigns a
  live site to the buyer, with its own renewal tracking and tokenised `/renew`
  flow
- Self-updating fleet: each site records its build commit. The host sees which
  sites are behind and redeploys them from the latest GitHub release
- Secret backfill: detects host secrets a site is missing and fills them in
  without overwriting deliberately-changed values

### Embedding

- Generated `<script>` and `<iframe>` snippets to drop the booking form onto an
  existing site
- `/order.js` widget turns any `data-add-listing` link on the operator's own
  site into a live multi-item cart, with per-origin CORS
- Iframe-aware checkout (popup vs redirect, hidden header, auto-resize) and a
  dynamic, CDN-cached `/custom.css` for restyling public pages

### SMS

- Two-way SMS to attendees via the SMS Gateway for Android relay, with message
  text and phone numbers encrypted before they leave the server
- Signed inbound webhook ingests delivery receipts and replies, matching inbound
  messages to the right attendee by phone

### Feeds

- ICS calendar feed (`/feeds/listings.ics`) for calendar apps
- RSS feed (`/feeds/listings.rss`) for feed readers
- CalDAV operations feed (`/caldav/events.ics`) of bookings for staff calendars,
  filtered per agent so a driver sees only their jobs

### Email Notifications

- Automatic confirmation email to attendees and notification email to admins on
  each registration
- Five HTTP API providers: Resend, Postmark, SendGrid, Mailgun (US/EU)
- Customisable email templates using Liquid syntax (subject, HTML body, text
  body)
- Built-in template filters: `currency` (formats amounts) and `pluralize`
- Configured in admin settings - optional, the system works without it

### Contact form

- Optional contact form on the public contact page
- Enabled per-site from **Site → Contact** — only needs a configured business
  email
- Submissions are CSRF-protected and emailed to the business address (reply-to
  set to the sender)
- [Botpoison](https://botpoison.com) proof-of-work spam protection is a
  progressive enhancement: set `BOTPOISON_PUBLIC_KEY`/`BOTPOISON_SECRET_KEY` and
  submissions must also pass server-side verification

### Site pages

- Owners and editors create pages under **Site → Pages**.
- The **Hidden** checkbox removes a page from public menus and `/sitemap.xml`.
- Its direct `/page/:slug` link remains public and returns
  `X-Robots-Tag: noindex, nofollow`.
- Visible children of a hidden page appear at the top menu level.
- Fixed pages do not have this checkbox.
- A fresh CDN copy of the sitemap can show the previous state for up to one minute.

### Public JSON API

- RESTful API for listing and booking (`/api/listings`, `/api/listings/:slug`,
  `/api/listings/:slug/availability`, `/api/listings/:slug/book`)
- No API key required - it serves the same data as the public booking pages
- CORS-enabled for cross-origin requests

### Admin API

- Manage listings, groups, and holidays as JSON, with the same operations as the
  admin area
- Send an API key with every request: `Authorization: Bearer YOUR_API_KEY`.
  Owners create keys on the **API Keys** page under **Users**
- Open `/admin/api-keys/docs` for the complete generated reference, with request
  and response examples for every endpoint
- Detailed questions — such as how a group's members are found through
  `group_ids`, or which groups include hidden ones — are answered in the
  built-in admin guide's Admin API section (`/admin/guide`)

### Import Google, Facebook, and Etsy reviews

Set `API_HOSTNAME` and `API_KEY` in the environment or the repo `.env` file.
Use an owner API key for a site with External Sources on and a Reviews API
that can save external IDs. The scraper also needs `APIFY_TOKEN` or
`APIFY_API_TOKEN`. Pass `--token-file <file>` to read that token from a file.

```sh
deno task google:reviews --place-id ChIJ_your_place_id --max-reviews 100 --plan
deno task facebook:reviews --page https://www.facebook.com/your-page --max-reviews 100 --plan
deno task etsy:reviews --shop https://www.etsy.com/shop/your-shop --max-reviews 500 --plan
```

`--plan` runs the Apify scrape and reads Tickets, but makes no changes to
Tickets. Remove it to apply the plan using a fresh scrape. Google and Facebook
ask for up to 100 reviews by default, and Etsy asks for up to 500. Google and
Facebook accept `--max-reviews` from 1 to 10000, and Etsy accepts 20 to
10000. Each scrape has an Apify charge cap of $5, including a plan. The import
does not enable reviews on the site or delete records that are missing from a
scrape.

The JSON report lists reviews that the import creates, updates, skips, or
leaves unchanged. The import skips ratings without text and keeps written
reviews with low ratings. Facebook recommendations have no star rating
unless Facebook supplies one.

The import uses the **Google reviews**, **Facebook reviews**, and **Etsy
reviews** external sources. Run one import at a time per site. An existing
source must point to the same Google place, Facebook page, or Etsy shop.
Google supplies a review ID. Facebook supplies an ID in a post or
recommendation permalink (including `pfbid`), or in a review, recommendation,
or post ID field. A profile URL or profile ID does not identify a review. Etsy
supplies its own review ID. The import skips reviews without a reliable ID and
leaves the display URL blank if there is no review permalink. When a new
review's permalink is already in use, the import skips the row instead of
changing the existing review. When an imported review's permalink changes to
one already in use, the import keeps its saved link.

Etsy reviews also link to the listing, its groups, and the page or news post
that the review text names. The shop must already have an Etsy listing source.
The first run links reviews that the old Etsy importer saved by their Etsy
review URL.

Google, Facebook, and Etsy records stay separate even when the names and words
match. The providers do not give the import a shared review ID. The import
matches updates by the external source and review ID only. It keeps manual
item links and does not change a review with more than one external link.

### Webhooks

- Outbound POST on every registration (free or paid) to per-listing and/or
  global webhook URLs
- Payload: name, email, phone, address, amount, currency, payment ID, ticket
  URL, per-ticket details, and how the booking was made (`source`)
- Multi-listing bookings send one consolidated webhook

<details>
<summary>Example webhook payload</summary>

<!-- This example is tested - see test/shared/webhook-example.test.ts -->

```json
{
  "address": "42 Oak Lane, Bristol, BS1 1AA",
  "amount_owed": 0,
  "business_email": "hello@example.com",
  "currency": "GBP",
  "email": "alice@example.com",
  "name": "Alice Smith",
  "notification_type": "registration.completed",
  "payment_id": "pi_3abc123def456",
  "phone": "+44 7700 900000",
  "price_paid": 3000,
  "source": "public",
  "special_instructions": "Wheelchair access needed",
  "ticket_url": "https://tickets.example.com/t/A1B2C3D4E5",
  "tickets": [
    {
      "date": "2025-08-20",
      "listing_name": "Summer Workshop",
      "listing_slug": "summer-workshop",
      "quantity": 2,
      "ticket_token": "A1B2C3D4E5",
      "unit_price": 1500
    }
  ],
  "timestamp": "2025-08-20T14:30:00.000Z"
}
```

Prices are in the smallest currency unit (for example pence, cents). The
`source` field says how the booking was made: `public` is a booking the person
made online, `admin` is a booking an admin added by hand, and `unknown` means
no stored contact history holds the answer. For
multi-listing bookings the `tickets` array contains one entry per listing and
the `ticket_url` combines tokens with `+` - one webhook, not several.

</details>

### Encryption

- **Hybrid RSA-OAEP + AES-256-GCM** for attendee PII (name, email, phone, postal
  address) and payment references
  - Public key encrypts on submission (no auth needed)
  - Private key only available to authenticated admin sessions
  - A database dump alone is not sufficient to recover PII - an attacker also
    needs the encryption key from the environment
- **AES-256-GCM** for API credentials and selected configuration fields
- **PBKDF2** (600k iterations, SHA-256) for password hashing
- Three-layer key hierarchy: env var root key → RSA key pair → per-user wrapped
  data keys
- The data key is wrapped with each owner, manager, agent, and scanner password
  and each API key. These credentials are never stored, so a database dump plus
  the environment key still cannot decrypt PII without one of them
- Activity log entries are encrypted with the owner's public key:
  unauthenticated code (webhooks, error handlers) can write them, but only a
  logged-in admin can read them
- If every owner, manager, agent, and scanner password and every API key is
  lost, protected data cannot be recovered

### Concurrency

- Capacity check + insert in a single SQL statement to reduce the window for
  overbooking
- Payment webhook idempotency via two-phase locking on `processed_payments`
  table
- Stale reservation auto-cleanup after 5 minutes

### Security

- CSRF: double-submit cookie with 256-bit random tokens, path-scoped, plus an
  HMAC-signed cookieless fallback so checkout works inside in-app browsers that
  block cookies
- Rate limiting: 5 failed logins → 15-minute IP lockout (IPs HMAC-hashed before
  storage), plus separate lockouts on unknown ticket tokens and failed API keys
- SSRF guard: any URL the server fetches on the operator's behalf is forced to
  public HTTPS (localhost, `.internal`, and raw IPs rejected)
- Boot-time config checks: refuses to start with a missing/short encryption key
  rather than run insecure
- Constant-time password comparison with random delay
- Session tokens hashed before database storage, 24-hour expiry, HttpOnly
  cookies
- Content-Type validation on all POST endpoints

These measures aim to raise the cost of common attacks. They do not guarantee
security against all scenarios - proper operational practices (key management,
access control, monitoring) are equally important.

---

## Alternative Deployment

The production platform is Bunny Edge Scripting (see above). One prebuilt OCI
image serves every other target. `devenv.nix` defines it as
`outputs.tickets-image`. The image carries the pinned Deno runtime, built static
assets, and server module cache. It runs as an unprivileged user on x86-64
hosts.

The `Create Release` workflow calls `.github/workflows/publish-image.yml` after
the GitHub release succeeds. Image publication requires `main` in
`chobbledotcom/tickets`. Each image uses the release run's exact commit and has
a `sha-<commit>` tag. Only GitHub's latest release can replace
`ghcr.io/chobbledotcom/tickets:latest`. Ordinary merges to `main` do not publish
images.

If image publication fails, the GitHub release remains available. Retry the
failed image job from the release workflow run. A superseded release can publish
its commit image, but it cannot replace `latest`.

The image build keeps the database FFI library path for Deno. It removes
`LD_LIBRARY_PATH` only for the nested devenv command. That command uses its own
C++ runtime.

GitHub creates the registry package as private on the first publish. A
repository admin must make it public once. Open the `tickets` package in the
`chobbledotcom` organisation on GitHub. Select Package settings, then Change
visibility.

### Docker

```bash
docker run -p 3000:3000 \
  -v tickets-data:/data \
  -e DB_URL="file:/data/tickets.db" \
  -e DB_ENCRYPTION_KEY="your-base64-key" \
  ghcr.io/chobbledotcom/tickets:latest
```

The image uses a local SQLite file by default - set `DB_URL` and `DB_TOKEN` to
point at a remote Turso database instead if you prefer.

### Platforms

Deploy to:
[DigitalOcean](https://cloud.digitalocean.com/apps/new?repo=https://github.com/chobbledotcom/tickets/tree/main)
|
[Render](https://render.com/deploy?repo=https://github.com/chobbledotcom/tickets)
|
[Koyeb](https://app.koyeb.com/deploy?type=docker&image=ghcr.io/chobbledotcom/tickets:latest&name=chobble-tickets&ports=3000;http;/)

Each platform's config in this repository (`fly.toml`, `render.yaml`,
`.do/deploy.template.yaml`) points at the published image. You can also deploy
with [Fly.io](https://fly.io) (`fly launch`) or any Docker host.

DigitalOcean App Platform does not watch GHCR images. It redeploys a `latest`
image only when you ask it to: open the app, choose Actions, then Rebuild &
Deploy — or run `doctl apps create-deployment <your-app-id>`.

## Repository layout

For the current repository layout and path conventions, see
[`repo-structure.md`](./docs/repo-structure.md).

---

## Development

### Screenshots

The screenshot runner starts a throwaway local site, completes setup, and fills
it with sample listings and attendees. It captures a 390 by 844px mobile
viewport at 2x device scale, producing retina PNG files under
`screenshots/<theme>/`.

```bash
deno task screenshot:attendees-list
deno task screenshot:listing
deno task screenshot:all
deno task screenshot attendees-list,listing --theme forest
deno task screenshot all --theme all --output ../tickets-site/images/screenshots
deno task screenshot listing-attendees --element 'form[action$="/attendee"]'
deno task screenshot --scenario ../tickets-site/scripts/screenshots/charity-events.js \
  --output ../tickets-site/images/screenshots
```

Themes are applied through the site's custom CSS form. The choices are
`default`, `forest`, `sunset`, and `ink`. Use `--theme all` to capture every
selected page in every theme. Set `CHROMIUM_EXECUTABLE` when Chromium is not in
Playwright's normal browser cache. On NixOS, `devenv shell` provides Chromium
and sets this variable for you.

Form scenes such as `listing-form` and `add-attendee-form` hide the rest of the
page, trim the image to the visible content, and add 32px of the page background
around it. Use `--element` with any CSS selector to make an element-only version
of another scene.

External scenario modules own one specific screenshot's data, custom CSS, and
browser steps while reusing this runner's temporary site and high-resolution
capture. Pass their path with `--scenario`. The scenario's `name` sets the PNG
filename directly inside `--output`. A scenario can set its own viewport when a
wider layout is part of the screenshot. Set `adminSetup: false` when the
scenario needs to capture the site before setup. The runner skips admin setup,
Stripe, and the saved theme, then applies the scenario's CSS after its browser
steps.

Pass `--layers` with an external scenario to also write transparent background,
controls, and text layers. They are named `<scenario-name>__layer-<layer>.png`
next to the normal screenshot.

```bash
deno task screenshot --scenario ../tickets-site/scripts/screenshots/charity-events.js \
  --layers --output ../tickets-site/images/screenshots
```

Pass `--social` (one of `facebook`, `instagram-landscape`, `instagram-portrait`,
`instagram-square`, a comma-separated list, or `all`) to also write a
social-media-sized copy of each screenshot next to the original. The runner
takes the page background colour and extends one side of the canvas until the
image reaches the target's aspect ratio, then downscales to the target's pixel
size if the result is larger. Variants are named `<theme>/<name>__<target>.png`
(or `<scenario-name>__<target>.png` for scenarios). For example,
`dashboard__facebook.png` is the Facebook share size (1200 by 630px) of the
dashboard screenshot.

```bash
deno task screenshot all --social facebook,instagram-portrait
deno task screenshot dashboard --social all
```

### Specification evidence

`deno task specs:evidence` runs only Cucumber cases that declare evidence. It
runs them one at a time and captures each declared final page before that
scenario's test database is removed. Normal `specs` and `test` runs do not start
Chromium. Commit local changes before running it: the task refuses a dirty Git
worktree so the manifest cannot name a commit that differs from the captured
code.

The task writes a versioned `reports/evidence/manifest.json` and PNG files under
`reports/evidence/assets/`. The manifest uses the authored story, rule, case,
and capture IDs. It includes the app commit, image hash and dimensions, browser
profile, viewport, and presentation type. Raw Cucumber messages and reports are
not part of this evidence folder. The `spec-evidence` workflow is manual: an
operator starts it from the Actions tab. It checks the captures and uploads this
folder as the stable `tickets-evidence` artifact with GitHub's 35-day retention.
The Tickets website imports that artifact into a reviewed pull request and keeps
its ordinary site build offline.

### Guide videos

`deno task guide:record create-a-listing` records a real admin session, adds
three.js camera zooms and a focus vignette, and writes a silent MP4 under
`reports/guides/`. The recorder drives the real forms one character at a time
and scrolls at human speed. It uses a throwaway site, so it never touches a real
database.

`deno task guide:check` compares the Cucumber evidence with the screenshots each
video used. It prints a freshness score and warns when a guide falls below 80
percent. The check is advisory: it offers to refresh the guide or leave it for a
separate branch.

`deno task guide:publish` renders each guide to an MP4 and uploads it to the
Bunny CDN under a content-hashed name, then returns the map the edge build bakes
in. The deploy runs this before the edge build, and skips it when the CDN
secrets are absent. The create listing form then shows a video camera link beside
its title, and the link plays the video in the admin modal. Three.js renders the
frames at build time and never reaches the deployed script. See
[Guide videos](./docs/guide-videos.md).

```bash
# Enter the development shell (installs the pinned Deno and the other tools),
# then run all checks
devenv shell
deno task precommit

# Run locally
DB_URL=libsql://your-db.turso.io DB_TOKEN=your-token \
  DB_ENCRYPTION_KEY=your-base64-key deno task start

# Or run against a throwaway in-memory database, with no Turso account
DB_URL=:memory: DB_ENCRYPTION_KEY="$(openssl rand -base64 32)" deno task start

# Same, restarting whenever a source file changes. An in-memory database is
# emptied by each restart, so use a file to keep your setup across edits:
# DB_URL=file:./local.db
DB_URL=:memory: DB_ENCRYPTION_KEY="$(openssl rand -base64 32)" deno task dev

# Run tests (stripe-mock downloaded automatically)
deno task test
```

On first launch, visit `/setup/` to set admin credentials and currency. Payment
providers are configured at `/admin/settings`.

### Available tasks

```
deno task start          # Run server
deno task dev            # Run server, restarting on source changes (static assets build once, so editing the stylesheet partials or bundle inputs needs the task restarted)
deno task test           # Run tests
deno task test:coverage  # Tests with coverage report
deno task lint           # Format and lint code with Biome
deno task lint:ci        # Strict read-only lint (what precommit runs everywhere)
deno task typecheck      # Type check
deno task build:edge     # Build for Bunny Edge
deno task build:desktop  # Build the desktop app (pass --release for packaged output)
deno task start:desktop  # Build and open the desktop app locally
nix build .#default      # Build the desktop package from source via flake.nix
deno task deploy:edge <script-id> # Build, upload, and publish to Bunny Edge using BUNNY_ACCESS_KEY from .env
deno task cache:site <script-id> # Check the Bunny cache policy. Add --apply <reported-hostname> to install it.
deno task backup         # Dump the database out-of-band (uploads to storage; --out <path> for a local .zip)
deno task restore <backup.zip> # Restore the database at DB_URL from a local backup using DB_TOKEN from .env
deno task snapshot --out <path.sqlite> # Copy the complete remote database to a local SQLite file
deno task migrate:turso   # Copy a remote database into a new Turso database
deno task rotate:db-key   # Replace one built site's database key through Turso or Bunny, wait a minute, then send the new key to the site
deno task check:tla       # Check model registration, .model bindings, symbolic rules, and context paths
deno task check:model-guides # Check that every maintained safety model has a current walkthrough
deno task model-guides    # Generate the model walkthrough pages under docs-output/models/
deno task cpd:tla         # Check maintained TLA files for duplicate token sequences
deno task verify:models   # Run Apalache safety proofs, negative controls, and Translator conformance checks
deno task precommit      # All checks (typecheck, lint, cpd, build:edge, test:coverage)
```

### Safety models

Controlled-English specifications in `verification/*.model` state the maintained
safety rules. TypeScript bindings compile those rules for Apalache. The
[model verification guide](docs/model-verification.md) explains the commands,
the `Translator` check, evidence boundaries, and code grade limits. The
[model walkthroughs](https://chobbledotcom.github.io/tickets/models/) explain
each safety model in everyday words and link its rules to code.

### Database key rotation

Use the Secrets tab of a built site, or run `deno task rotate:db-key`.
The host removes every old key, waits one minute, then stores and sends the new key.
The timer page uses a GET, so a page reload does not remove the keys again.
A new start replaces an older timer link, but cannot interrupt a provider request or secret push.
The host refuses completion during a code update. Open the timer page again after the update ends.

The `built_sites.database_key_rotation_started` column holds the rotation claim:

- A positive value is the unique start in epoch milliseconds. Completion requires a full minute after this start.
- A negative value owns a provider operation. The host refuses other rotations until the operation ends.
- Zero means that no rotation waits.

An error remains visible and releases the claim. A refused removal does not restore an older timer link.
The provider can remove keys before it reports an error. Start again to allow a full pause after that request.

If the runtime stops before it releases a claim, the negative value remains.
Do not clear this value while a request still runs. Concurrent rotations can leave the site with an invalid key.
After you confirm that the request stopped, clear the claim for that site on the host database:

```sql
UPDATE built_sites
SET database_key_rotation_started = 0,
    site_data_revision = site_data_revision + 1
WHERE id = :site_id AND database_key_rotation_started < 0;
```

Start a new rotation after you clear the claim. The new rotation waits the full minute.

### Environment variables

| Variable            | Required | Description                              |
| ------------------- | -------- | ---------------------------------------- |
| `DB_URL`            | Yes      | libsql database URL                      |
| `DB_TOKEN`          | Yes\*    | Database auth token (\*remote databases) |
| `DB_ENCRYPTION_KEY` | Yes      | 32-byte base64-encoded AES-256 key       |

Optional:

| Variable                       | Description                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_EMAIL_ADDRESS`          | Enables a superuser recovery account and the owner-only Support page (`/admin/support`). The email local-part (before `@`) must be a valid username: 1–64 characters (the SMTP limit), letters, numbers, hyphens, and underscores only. Email delivery must be configured before the superuser can be enabled.    |
| `SUPPORT_PAGE_TEXT`            | Optional markdown for the Support page (requires `ADMIN_EMAIL_ADDRESS`). Use literal `\n` for line breaks. The form beneath it delivers to `ADMIN_EMAIL_ADDRESS` and needs a business email, like the contact form.                                                                                               |
| `SUPPORT_FORM_NAG_DAYS`        | Optional positive integer (default `7`): how long the Support page shows a "you last submitted this form …" notice after a submission, to discourage duplicates.                                                                                                                                                  |
| `BOTPOISON_PUBLIC_KEY`         | Optional [Botpoison](https://botpoison.com) public key. When set with `BOTPOISON_SECRET_KEY`, adds proof-of-work spam protection to the contact form (which otherwise works without it).                                                                                                                          |
| `BOTPOISON_SECRET_KEY`         | Optional Botpoison secret key. Used server-side to verify contact form submissions when Botpoison is enabled.                                                                                                                                                                                                     |
| `UPTIME_KUMA_URL`              | Uptime Kuma 2.4 or newer URL for built-site maintenance monitors. Requires `CAN_BUILD_SITES=true`, `UPTIME_KUMA_USERNAME`, and `UPTIME_KUMA_PASSWORD`. A public host must use `https`. Cleartext `http` is allowed only for a local network address (loopback, private, CGNAT, link-local, or IPv6 unique-local). |
| `UPTIME_KUMA_USERNAME`         | Uptime Kuma username. Requires `UPTIME_KUMA_URL` and `UPTIME_KUMA_PASSWORD`.                                                                                                                                                                                                                                      |
| `UPTIME_KUMA_PASSWORD`         | Uptime Kuma password. Requires `UPTIME_KUMA_URL` and `UPTIME_KUMA_USERNAME`.                                                                                                                                                                                                                                      |
| `UPTIME_KUMA_INTERVAL_MINUTES` | How often built-site monitors run. Any positive whole-minute interval is allowed. Defaults to `15`.                                                                                                                                                                                                               |
| `TURSO_API_TOKEN`              | Turso platform API key used to create databases. `deno task migrate:turso` asks for it when it is not set.                                                                                                                                                                                                        |
| `TURSO_ORGANIZATION`           | Turso organization used for new databases. The migration task discovers or asks for it when it is not set.                                                                                                                                                                                                        |
| `TURSO_GROUP`                  | Turso group used for new databases. The migration task discovers or asks for it when it is not set.                                                                                                                                                                                                               |
| `DEBUG_KEY`                    | Optional diagnostic key. `GET /health` returns a plain `Up :)` by default; a request carrying a matching `X-Debug-Key` header gets a small JSON payload (build commit, build timestamp, server time). Unset ⇒ the verbose response is disabled.                                                                   |

**Database maintenance:** pruning of expired sessions, rate-limit rows, payment
records, and optional orphan attendees runs automatically while serving
requests. For quiet sites, configure an external monitor to send an
authenticated `POST /scheduled` on the schedule you need. Each site needs its
own key. New managed Uptime Kuma monitors default to every 15 minutes. A builder
with Uptime Kuma configured can inspect and add these monitors from each built
site's **Scheduled maintenance** tab. See the
[scheduled maintenance guide](docs/scheduled-maintenance.md) for setup and CDN
rules.

**Backups:** every table is dumped to a single `.zip`, with table reads
keyset-paginated so no single response trips libsqld's "Response is too large"
payload cap (the server limit behind Bunny's databases). Backups run
**out-of-band**, not inside the migration: a full dump of a ~31-table schema
cannot fit alongside a migration within one edge request's
[50-subrequest budget](https://docs.bunny.net/scripting/limits), so migrations
only migrate. Use GitHub Actions or `deno task backup` before an upgrade.

Use the deploy workflows below to upgrade Bunny sites. For Deno Deploy, use
your external deployment process. The admin pages do not install releases.

Restores run out of band because realistic imports exceed Bunny's per-request
subrequest limit. Put the target database's `DB_URL`, `DB_TOKEN`, and
`DB_ENCRYPTION_KEY` in `.env`, then run `deno task restore <backup.zip>`. The
task checks the backup, shows its available table, row, statement, and schema
details, and asks for a typed confirmation before deleting any data. It reports
each restore step and shows the backup's recorded commit when one is available.

**Local SQLite snapshots:** developers can copy a remote database into one
complete SQLite file using the same `DB_URL` and `DB_TOKEN` as the app:

```bash
mkdir -p .local-data
deno task snapshot --out .local-data/site.sqlite
```

The task reads `DB_URL` and `DB_TOKEN` from `.env`. Values in that file take
priority over existing shell variables. It then uses libSQL page-level sync,
moves all WAL data into the main file, and checks the finished database before
publishing it. It refuses to replace an existing file. The temporary replica is
created beside the output and removed on success or failure. Local `.sqlite`
files and `.local-data/` are ignored by Git. Run this only on a development
machine. It needs a local filesystem and the native libSQL client. The file
contains the database exactly as stored, including encrypted personal data, but
it does not include environment secrets or files held in Bunny Storage.

**Migrate to Turso:** run `deno task migrate:turso` to copy a remote libSQL
database into a new Turso database. The task asks for the source database URL,
its password or token, and the new database name. It uses `TURSO_API_TOKEN` from
`.env` or the shell when available. Otherwise, it asks for the API key without
showing it. It uses `TURSO_ORGANIZATION` and `TURSO_GROUP` when set. Otherwise,
it discovers the available choices and asks only when there is more than one.

The task checks that the destination name is free before downloading the source.
It creates a verified standalone SQLite snapshot, then streams that file through
Turso's native database upload API. It does not rebuild the database one SQL
statement at a time. If token creation or upload fails, it deletes the
incomplete Turso database. On success it prints the new `DB_URL` and `DB_TOKEN`.
Keep using the source `DB_ENCRYPTION_KEY`. That key is not stored in the
database file.

The deploy workflows back a site up (via `POST /instance/site-credentials`)
before deploying to it (the staging push-to-`main` trigger is the one exception
— see below):

Each job that reads a secret names a GitHub environment. Store each secret in
its environment, not at the repository level, and let only the `main` branch
use the environment. Every branch that a person pushes can read a repository
secret.

- `staging`: the staging deploy.
- `production`: the production, client, and restore deploys, the release, and
  the backup.
- `sandbox`: the payment and email sandbox runs.

- **`.github/workflows/backup.yml`** (manual) — backs up the main instance's own
  database with `DB_URL` / `DB_TOKEN` / `STORAGE_ZONE_NAME` / `STORAGE_ZONE_KEY`
  secrets.
- **`.github/workflows/deploy-clients.yml`** (manual) — upgrades the built
  client sites that accept the published tier. It asks the main instance for the
  DB credentials of the sites on that tier (each site's own full-access token —
  the workflow only reads, to take backups), backs each up to the builder's
  storage, then deploys. The job log names each site by its numeric site id. It
  masks the site URL and the database URL and token before any step can print
  them, so the public log holds no client address or database credential. A
  site that is not activated has no live page and accepts no writes, so the
  deploy updates it without the update wait. The **`tier`** run input
  (`alpha` default, then `beta` or `release`) is the release channel being
  published: each site carries its
  own `updates` channel and only the sites at the deploy's tier or more eager
  are returned — a `release` deploy reaches every site, `beta` reaches beta +
  alpha sites, `alpha` only alpha sites. The default is `alpha` (the smallest
  blast radius), so you ship a risky build to alpha sites first and reaching the
  whole fleet is the deliberate `release` choice. For a canary (`alpha`/`beta`)
  the workflow **fails closed** unless the main instance echoes the tier back in
  its response, so running it against a master that predates tier filtering
  (which ignores the filter and returns the whole fleet) cannot silently
  deploy to everyone — upgrade the master first. It needs the `MAIN_INSTANCE`
  URL secret plus `STORAGE_ZONE_*` and `BUNNY_ACCESS_KEY`. CDN-enabled builds
  additionally need the five optional CDN secrets below. The `MAIN_INSTANCE_KEY`
  that authorizes the credentials endpoint is a **stored secret** (set the
  same value as the main instance's `MAIN_INSTANCE_KEY` env). It is never a
  run input, because GitHub writes run inputs to the public job log.
- **`.github/workflows/bunny-deploy.yml`** (staging) and
  **`.github/workflows/production-deploy.yml`** — same flow narrowed to the
  single site whose script id matches `BUNNY_STAGING_SCRIPT_ID` /
  `BUNNY_SCRIPT_ID` (the deploy **fails unless exactly one** fleet site
  matches), via the shared `backup-site` action. They read the
  `MAIN_INSTANCE_KEY` secret. **Only manual runs back up:** the staging
  push-to-`main` trigger (a merge) deploys without a backup, so it needs no `MAIN_INSTANCE_KEY` / `MAIN_INSTANCE` / `STORAGE_ZONE_*`
  secrets — just `BUNNY_STAGING_SCRIPT_ID` and `BUNNY_ACCESS_KEY`, the
  `STAGING_SITE_URL` repository variable (the staging site's https origin,
  which the update-mode wait polls), plus the optional CDN secrets when CDN
  publishing is enabled. A manual run backs up by
  default (needing those backup secrets) and can untick
  **Back up the database before deploying** to skip it — the escape hatch for
  when the backup itself is broken. Production's update-mode wait polls the
  `MAIN_SITE_URL` secret (the production site's https origin) when the run
  has no script id. The script id falls back to `BUNNY_SCRIPT_ID` the same
  way. A run with an overridden script id looks that site's URL up on the
  main instance.

**Optional static CDN builds:** set all five repository secrets `CDN_URL`,
`CDN_BUNNY_STORAGE_ZONE_NAME`, `CDN_BUNNY_STORAGE_ZONE_KEY`,
`CDN_BUNNY_STORAGE_HOST`, and `CDN_BUNNY_PULL_ZONE_ID` to publish
site-independent browser bundles and image-codec WASM to a dedicated Bunny
Storage/Pull Zone during the build. `CDN_BUNNY_STORAGE_HOST` is the Storage API
hostname shown on the zone's Bunny Storage **Access** page, such as
`storage.bunnycdn.com` or `uk.storage.bunnycdn.com`. It has no default because
it must match the zone's primary region. The existing `BUNNY_ACCESS_KEY` secret
purges that pull zone after every successful upload. Each upload carries its
SHA-256 checksum, and the build then fetches every public URL and verifies its
bytes and media type before emitting a script that depends on it. The generated
script contains immutable, content-addressed CDN URLs and the matching CSP
origin. These values are not runtime Bunny script secrets. Configure the pull
zone's browser cache override for a long lifetime because these paths change
whenever their content or media type changes. Site-bound assets such as the
embed bootstrap and dynamic order widget remain in each script. If all five CDN
secrets are absent, the build remains fully self-contained. A partial
configuration fails the build. Historical restore builds intentionally receive
none of these secrets and therefore retain their embedded assets.

Tune `BACKUP_PAGE_SIZE` (default 500 rows per read) via env if a single page
ever approaches the payload cap.

**Restoring to a point in time:** the running build records the git commit it
was built from into its own `settings` table (`current_script_commit`, written
on boot and cleared if a build ships without one, so it never goes stale), so every
dump carries the commit the site was running when the backup was taken.
Restoring a backup rolls back the **data** and surfaces that commit (the full
SHA). To roll the **code** back to match, run the
**`.github/workflows/restore-deploy.yml`** workflow with that commit and the
target script id. It builds the edge bundle fresh from our repository at that
commit (git is the per-commit source of truth) and deploys it — so a restore
only ever redeploys a commit from our own history, never code carried inside an
(untrusted) uploaded backup file. For safety the workflow validates the commit
is a full SHA and deploys via the external Bunny action pinned to an immutable
SHA, so the production API key is never handed to a deploy wrapper loaded from
the checked-out (possibly old) commit. (The rebuilt old code reports the rebuild
time as its build version, so the in-app updater can miss the latest
release afterwards — redeploy latest via the normal deploy workflow to return to
it.)

See the
[CONFIG_KEYS reference](https://chobbledotcom.github.io/tickets/doc.ts/~/CONFIG_KEYS.html)
for all optional variables (email providers, Apple Wallet, image uploads, and
more).

---

## Tech Stack

- **Runtime**: Deno - runs standalone, via Docker, or on Bunny Edge Scripting
- **Database**: libsql (local SQLite or remote Turso)
- **Payments**: Stripe, Square, SumUp
- **Build**: esbuild, single-file output
- **Templates**: Server-rendered JSX
- **Crypto**: Web Crypto API (AES-256-GCM, RSA-OAEP, PBKDF2)

## License

AGPL-3.0-only - developed by [Chobble CIC](https://www.chobble.com), a community
interest company.
