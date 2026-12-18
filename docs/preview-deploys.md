# Branch previews

A pull request from this repository gets its own Tickets site on the staging
Bunny account when it has the `has-preview` label. Add the label when the
change has something visual to see. The workflow is
`.github/workflows/preview.yml`. The commands are in `scripts/preview.ts`.

## What happens

| Event                              | Result                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| A pull request with the `has-preview` label opens, reopens, or gets the label | The workflow creates a database, a script, and a pull zone. It sets up the site. |
| A push to the branch of a pull request with the label | The workflow deploys the new build and publishes the branch guide videos. The database is not reset. |
| The pull request closes or merges  | The workflow deletes the Stripe webhooks, the script, its pull zone, and the database. |
| A pull request from a fork         | Nothing happens. A fork run has no secrets.                                       |
| A person starts the workflow by hand | The reset job deletes the preview of the branch that the person names.         |

GitHub starts the workflow when a person adds the label to an open pull
request. The workflow reads the label on each run, so a push to a pull request
without the label deploys nothing. A preview that exists stays until the pull
request closes, even when a person removes the label. The close run deletes the
preview. A delete of a preview that does not exist does nothing.

The pull request shows a "View deployment" link for the `preview`
environment. The job summary shows the same address. The address ends in
`.b-cdn.net`, the stable name of the site.

Each deploy checks the cache policy on the script's own pull zone. It updates
only rules and settings that differ. The zone bypasses the cache for requests with credentials.
It uses the origin lifetime only for public responses without a cookie to set.
The cache key includes the hostname, full query string, and request language.

## Guide videos

The preview deploy job builds the branch guide videos into the page. The build
action reads the current pointer of each guide from the staging CDN. The job has
the preview environment, so its build reads the staging CDN secrets.

A guide whose storyboard hash and pipeline version still match shows its current
video. A guide whose storyboard changed shows no video until a publish run
writes a new pointer. The publishers run after each merge to main.

The uploaded videos stay on the staging CDN after the preview closes. Their
names come from the video bytes, so a later preview can reuse them.

## Setup of a new preview

The workflow sets up a new preview through its own pages, as the owner does:

1. It opens `/setup` and completes it with the shared owner login.
2. It signs in with that login.
3. It saves the sandbox keys of SumUp, Square, and Stripe, in that order.
   Stripe stays the active payment provider.

Sign in to the preview with `PREVIEW_OWNER_USERNAME` and
`PREVIEW_OWNER_PASSWORD`.

The workflow saves the providers once, in the run that completes the setup.
The app refuses to switch back to a provider that already holds keys, so a
second pass cannot continue a half-made setup. A preview that is already set
up is left as it is, even when a person set it up by hand. If a save fails, the
job log names the provider and shows the reason that the site gave. Fix the
setting in the admin settings, or close the pull request and open it again.

The Stripe save registers a webhook for the preview in the sandbox Stripe
account. The cleanup deletes that webhook when the pull request closes. A
preview only accepts a Stripe test key. A key that does not start with
`sk_test_` stops the run.

## Example records

After setup, the deploy runs `scripts/preview.ts seed` with the owner login.
The command turns on every admin feature. It then adds the example records:

- one group, four events and two daily hire listings
- three categories (two at the top level and one child) with the listing linked to a parent and its child
- listings page intro copy and the category submenu navigation mode
- an about page with the listing linked to it
- copy for the home page, the about page, and every listing
- two images linked to the listing and the about page
- two customers at the Big Show and eight hire customers
- two reviews linked to the listing and the group
- warehouse locations in a tree, with some moved to Full and In quarantine
- 19 stock items and three pools for microphones, speakers and lights
- five power cables, with two on hold for Alice and one for Bob
- stock-to-listing links, including one bulk item that serves two listings with different needed quantities
- kit accessory links, including one shared accessory linked to two parent items
- two service events: Stage rig check holds one place at Acoustic Night and has a listing cost. Venue insurance holds no places and has an other business cost.
- a Tour Van run sheet for the owner, with drop-offs and collections
- stock reservations, checked-out kits, an overdue speaker and a returned light

Open **Deliveries** to check out the sound kit or record the return of the
lights. The first run uses the day of the first seed. Later deploys keep the
dates. Use the date picker to see that run again.

In **Forecast**, select the date four days after the first run to see peak demand.
Two customers need six lights between them. Only three lights are in service.
Open the Stock tab for Imani Cole to assign the second light.

The command runs on every deploy and keeps each record that already has the
same name, path, or SKU. A later deploy therefore does not add a second copy.

If two service events have the same example name, the log shows a warning.
The deploy skips that event and its costs. Other examples still load.
Give each event a different name before the next deploy to select the example.
A new deploy keeps cost corrections and reversals.

The seed moves warehouse statuses only for records that it creates in that run.
If a status move fails, the job stops. A later run does not replay moves on
existing records. It cannot tell an unfinished move from an operator change.
When the run completes, the job log warns for each item or location whose status
differs from the example. Each warning gives the record, its actual status, and
the expected status. Keep an intentional change. To restore the example, use
the status controls in the warehouse.

A retired record has no status control. Delete the retired record in the
warehouse, and the next deploy creates it again.

A status difference alone does not fail the deploy. The seed still adds
missing links. If the site refuses a link, the job fails. A later run
retries the missing link without a second status move.

The seed code lives in `scripts/preview/`. No seed page or seed code lives in
`src/`.

### Seed new features

When a pull request adds a feature with `has-preview`, update `scripts/preview/`
so the preview shows that feature. A reviewer can then open the preview and see
the feature with real records and states.

Keep one set of example data across the repository. Share the same fixtures and
schemas across:

- the preview seed in `scripts/preview/fixtures.ts`
- the unit and black-box tests in `test/`
- the Cucumber specs in `specs/`
- the admin API examples in `src/shared/admin-api-example/`

The preview seed writes records through the public admin API. The seed uses
the admin forms for the van and delivery times. It keeps other drivers and
existing schedules. The seed disables email and webhooks for example bookings.

## Names

One branch has one preview. The script name is
`Tickets - preview-<slug>-<hash>`. The database name is `pv-<long-hash>`.
Bunny allows 16 characters at most in a database name, so the database name
has no slug.

- `<slug>` is the branch name in lower case. Each run of other characters
  becomes one dash. The slug has 30 characters at most.
- `<hash>` is the first 6 hex characters of the SHA-256 of the exact branch
  name. Two branches that give one slug still get two previews.
- `<long-hash>` is the first 12 hex characters of the same SHA-256.

The delete step only touches a script whose name starts with
`Tickets - preview-`.

## Secrets

All secrets are in the `preview` environment. That environment must allow
every branch.

| Secret                                    | Use                                                       |
| ----------------------------------------- | --------------------------------------------------------- |
| `BUNNY_STAGING_ACCOUNT_KEY`               | The staging Bunny account. The scripts use it as `BUNNY_ACCESS_KEY`. |
| `STAGING_STORAGE_ZONE_NAME`               | Becomes `STORAGE_ZONE_NAME` on the preview.               |
| `STAGING_STORAGE_ZONE_KEY`                | Becomes `STORAGE_ZONE_KEY` on the preview.                |
| `HOST_EMAIL_PROVIDER`                     | Copied to the preview. The preview sends real mail.       |
| `HOST_EMAIL_API_KEY`                      | Copied to the preview.                                    |
| `HOST_EMAIL_FROM_ADDRESS`                 | Copied to the preview.                                    |
| `PREVIEW_OWNER_USERNAME`                  | The owner login that the setup creates.                   |
| `PREVIEW_OWNER_PASSWORD`                  | The owner password that the setup creates.                |
| `STRIPE_SECRET_KEY`                       | Stripe sandbox key. It must start with `sk_test_`.        |
| `SQUARE_ACCESS_TOKEN`                     | Square sandbox access token.                              |
| `SQUARE_LOCATION_ID`                      | Square sandbox location.                                  |
| `SUMUP_API_KEY`                           | SumUp sandbox key.                                        |
| `SUMUP_MERCHANT_CODE`                     | SumUp sandbox merchant code.                              |
| `CDN_STAGING_URL`                         | Static asset and guide video CDN for the build. Set all five CDN secrets or none. |
| `CDN_BUNNY_STAGING_STORAGE_ZONE_NAME`     | Static asset and guide video storage zone name.           |
| `CDN_BUNNY_STAGING_STORAGE_ZONE_KEY`      | Static asset and guide video storage zone key.            |
| `CDN_BUNNY_STAGING_STORAGE_HOST`          | Storage API host of that zone.                            |
| `CDN_BUNNY_STAGING_PULL_ZONE_ID`          | Pull zone that the build purges after an upload, and that serves the guide videos. |

The payment keys are not script secrets. The setup enters them in the admin
settings, where the app stores them in its database.

The workflow creates these secrets on each new preview:

- `DB_URL` and `DB_TOKEN` for the new database
- `DB_ENCRYPTION_KEY` and `SCHEDULED_TASK_KEY`, which are random
- `BUNNY_SCRIPT_ID`
- `BUNNY_API_KEY`, a copy of the staging account key. The site needs it to
  manage its own CDN, such as a custom domain.

A preview never receives `MAIN_INSTANCE_KEY`, the production Bunny key, or the
production storage zone key.

Anyone who can push a branch to this repository can read these secrets,
because a pull request run uses the workflow file of the pull request. The
staging account limits the Bunny risk. The host mail key is not limited. A
preview can send real mail from the host address.

## Rules that keep the data safe

- A secret that exists on a preview is never written again. A new
  `DB_ENCRYPTION_KEY` makes the kept database unreadable.
- The build is published only after every secret exists.
- A run that stopped half way continues on the next push. It finds each
  resource by name and does not make a second copy.
- The delete step deletes the Stripe webhooks first and the database last. A
  missing resource counts as deleted, so a rerun finishes the work.

## Reset a broken preview

A preview keeps its database between pushes. A preview can stay broken, for
example when its database does not match the build. A deploy to such a
preview then fails before the build deploys.

To make the preview new:

1. Open the workflow "Branch preview" in the Actions tab.
2. Choose "Run workflow". Start it from `main`. Type the branch name.
3. Wait for the reset job to finish. It deletes the Stripe webhooks, the
   script, its pull zone, and the database.
4. Run the last pull request run of the branch again, or push to the branch.
   The workflow makes a new preview and sets it up.

The reset job deletes data. A reset of a preview that does not exist does
nothing. Reset only a preview that is broken.

## When a run fails

1. Read the job log. Each Bunny error names the call and the status.
2. Push again, or run the failed job again. Every step is safe to repeat,
   except the provider setup that the section "Setup of a new preview"
   describes.
3. If the delete job names a pull zone, delete that pull zone by hand in the
   Bunny dashboard. Then run the job again.
