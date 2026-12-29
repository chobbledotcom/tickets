# Interface design principles

Use these principles when you design, review, or audit any screen, form, or
interaction in this platform. They adapt Don Norman's *The Design of Everyday
Things* (2013 edition) to Chobble Tickets.

Every screen serves people under different conditions:

- Buyers on a phone with a slow connection.
- Volunteer door scanners with a queue in front of them.
- Delivery agents on a route.
- Editors without access to personal data.
- Site owners who handle real money and irreversible encryption keys.

Good engineering in [Designing new systems](designing-systems.md) keeps the
code sound. These principles keep the interface understandable and safe for the
person who uses it.

## 1. Make the conceptual model visible

The designer cannot sit beside the user. The user builds a mental model from
the **system image**: the layout, labels, live state, and error text. A long
warning paragraph beside a control shows that the screen projects the wrong
model.

- Show rules through live state and before-and-after previews, not walls of
  text.
- Make hidden interactions explicit at the point of use. Examples include tax
  changes, deposit balances, group check-in scope, and payment modes.
- Keep one domain term for one concept across forms, buttons, errors, and
  `/admin/guide`.

## 2. Provide clear signifiers and feedforward

To cross the **Gulf of Execution**, a person needs **signifiers** (clear cues
for where and how to act) and **feedforward** (a clear signal of what the
action does before they trigger it).

- Make every interactive control look interactive, and make static text look
  static.
- Never render a dead or forbidden link. Gate each control on the same
  condition that its target enforces.
- State preconditions and scope on the trigger before the user submits. Do not
  wait for a refusal page to tell them why the button cannot work.

## 3. Organise by activity, not by database table

Group controls around the human **activity**, not around internal tables or
subsystems. Use **natural mapping** so each control sits directly on, or
directly beside, the object that it changes.

- Build pages around real operator and buyer jobs: sell a ticket, check a
  person in, edit a booking, run a delivery sheet, settle a balance.
- Isolate role workspaces to the controls that belong to that role's job.
- Place an action directly beside the record or section that it changes. Avoid
  distant toolbars that force the reader to hunt for the target.
- Keep the visual hierarchy aligned to task priority. Put the primary task
  first, and tuck secondary administration beneath or behind it.

## 4. Give immediate, honest feedback and show modes clearly

To cross the **Gulf of Evaluation**, a person needs immediate confirmation that
the system received an action and clear evidence of what changed. Hidden modes
cause severe slips because the same control produces different results.

- Acknowledge every action immediately. Lock submit buttons on POST forms to
  stop double submission, and show progress for slow work.
- For slow work, report real progress counts or time ranges rather than a
  silent pause.
- Report the exact outcome of an action: name the person, record, count, or
  amount that changed.
- Make every active mode unmistakable in the current viewport. Examples include
  test or sandbox payment mode, offline scanner mode, archived or inactive
  state, and multi-listing group scope.
- Never drop a user into a dead-end error with no diagnostic clue when local
  facts exist.

## 5. Put knowledge in the world and survive interruptions

Working memory holds three to five items and clears after a single
interruption. People at a venue door, in a shop, or on a phone face constant
interruptions.

- Keep active context visible beside every form and confirmation: record name,
  customer name, ticket count, dates, and money totals.
- Never put required information in a message that disappears on its own.
- Never force a user to memorise a value from one screen to type it on another.
- Preserve typed form input across validation errors, stale-form reloads, and
  interruptions wherever safe. Never wipe valid answers because one field
  failed.

## 6. Match error defences to slips and mistakes

**Slips** happen when a skilled user intends the right action and executes the
wrong one on autopilot. **Mistakes** happen when a user forms the wrong plan
from an unclear model. Both need different defences.

- Prefer **undo**, soft-delete, or deactivate-and-reactivate over confirmation
  dialogs for reversible actions.
- Reserve **forcing functions** (such as type-the-name interlocks or backup
  prerequisites) for genuinely irreversible or high-blast-radius actions. Overuse
  creates confirmation fatigue and trains operators to dismiss real warnings.
- Separate destructive controls visually and spatially from routine save or
  approve controls. Different actions must not share the same layout or opening
  steps.
- Add **sensibility checks** on money and capacity changes. Warn before the
  system saves an extreme change (for example, a tenfold price jump or a
  capacity drop below current bookings).
- Surface genuine conflicts to the operator with an explicit choice. Never
  auto-pick or move money on a guess.

## 7. Never blame the user

Treat every user error as a signal of a design flaw. Punitive errors cause
frustration and destroy trust at the **reflective** level.

- Accept flexible human input and normalise harmless variations (extra spaces,
  currency signs, common phone or date formats, unambiguous URLs) instead of
  rejection.
- Write every error in Simple Language. State what happened and the exact fix
  in plain words. Never show generic text such as `Field is invalid`.
- Let the user repair the exact field in place without a restart.

## 8. Guard against featuritis and tame complexity

Complexity is necessary when a domain is complex. Confusion is never necessary.
Adding ungrouped options destroys constraints and turns everyday tools into
cockpits.

- Before you add a field, button, or setting, ask if the system can derive it
  or choose a safe default.
- Unify overlapping controls into one clear abstraction instead of parallel
  flags.
- Use **progressive disclosure**. Show only the controls that apply to the
  active listing type, payment state, or enabled feature. Hide specialist tools
  until the operator turns them on.
- Distinguish primary data from secondary metadata. A page that gives equal
  visual weight to twenty actions gives weight to none.

## 9. Design for every constituency and practical security

The site owner who installs the platform is not its only user. There is no
average user. Inclusive design helps everyone without stigma, and excessive
security friction causes unsafe workarounds.

- Design for the hardest real environment: bright sunlight on a phone, one
  hand at a busy door, slow mobile signal, small screens, keyboard navigation,
  and assistive technology.
- Make security legible and recoverable. Where lost passwords or keys cause
  permanent data loss, guide recovery setup (`ADMIN_EMAIL_ADDRESS` and backups)
  directly in the onboarding flow.
- Respect all three emotional levels:
  - **Visceral**: calm layout, clear spacing, and readable typography.
  - **Behavioural**: fast, predictable interactions that stay under user
    control.
  - **Reflective**: honest pricing, clear privacy, and zero manipulative
    patterns.

## 10. Solve the right problem first

Follow the **Double-Diamond**: define the root human goal before you design a
screen. A feature request often names a control (the drill) instead of the goal
(the hole).

- State the user's activity and root goal in the behaviour contract before you
  write code (see [PR workflow](pr-workflow.md)).
- Trace the flow as a first-time buyer, an interrupted operator, and a stressed
  door volunteer before you commit to a layout.
- Observe real use where possible. What people say they need differs from what
  they actually do.

## 11. Show short dates with full tooltips

Keep calendar dates compact and consistent across every screen, table, and
confirmation panel.

- Render every single date as `1 Jan 27` inside
  `<time datetime="YYYY-MM-DD" title="Friday 1st of January 2027">`.
- Render date ranges without repeating the shared month or year:
  - Same day: `1 Jan 27`
  - Same month and year: `1-5 Jan 27`
  - Same year, different month: `1 Jan - 5 Feb 27`
  - Different years: `30 Dec 26 - 3 Jan 27`
- Put the full ordinal start and end dates in the range tooltip, for example
  `Friday 1st of January 2027 to Tuesday 5th of January 2027`.
- Use the shared components in `src/ui/templates/components/dates.tsx`
  (`ShortDate`, `DateRange`, and `BookingDateRange`).

## 12. Never show database IDs to users

Internal numeric IDs are implementation details, not domain names.

- Never render internal IDs (such as `Hold #1`, `Booking #1`, or
  `Customer #4`) in user-facing or staff-facing text.
- Identify records with human details: customer name, hold recipient, listing
  name, SKU, location path, and dates. Link directly to the record.
- Keep internal IDs in URLs, hidden form inputs, and API JSON payloads only.

## Design review checklist

Run these seven checks on any UI change alongside
[Pull request review checklist](review-checklist.md):

1. **Model**: Can a new user tell what this screen does and what happens next
   without `/admin/guide` or a warning paragraph?
2. **Signifiers and mapping**: Is every visible action permitted right now, and
   does each control sit beside the object that it affects?
3. **Activity and hierarchy**: Does the layout reflect the user's real job,
   with the primary task clear and secondary actions tucked away?
4. **Feedback and modes**: Does every action give immediate, specific feedback,
   and is every active mode unmistakable?
5. **Memory and interruptions**: If the user stops for ten minutes or reloads,
   does context stay visible and does typed work survive?
6. **Slips and mistakes**: Are reversible changes undoable, destructive actions
   isolated, and extreme money or capacity edits guarded?
7. **Input and featuritis**: Did we normalise flexible input, explain errors in
   plain words, and avoid new controls where a default or disclosure works?
8. **Dates and IDs**: Do dates use the short format with ordinal hover tooltips,
   and are internal database IDs hidden from visible text?
