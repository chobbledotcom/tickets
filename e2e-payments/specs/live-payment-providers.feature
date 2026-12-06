@story:payments.live-sandbox-contract
@owner:payments
@risk:high
@actor:customer
@actor:organiser
@edition:self-hosted
Feature: Real sandbox payments finish safely
  The nightly harness uses the real application, a visitor browser and each
  provider sandbox. A green case means the visible booking and Money records
  agree with the exact provider resource, including after a replay or an
  interrupted local write.

  Square's sandbox has no hosted buyer card page, so its driver completes the
  exact sandbox payment through the Square Payments API before the visitor
  browser follows the real application return URL. SumUp's callback is
  self-delivered by the harness with the genuine checkout id; the harness does
  not claim to prove SumUp's own webhook delivery.

  @rule:payments.live-free-booking-records-once @surface:admin @surface:public
  Rule: A free booking is recorded once
    The no-provider journey proves that setup, the public form and the admin
    assertions work before a third-party provider is involved.

    @case:live-payments.free-booking-once
    Scenario: A visitor makes a free booking
      Given the owner has published a free listing
      When a separate visitor books the listing
      Then the visitor sees the booking confirmation
      And the owner sees one attendee and no payment income
      And the owner's system map answers clean

  @rule:payments.live-stripe-refund-survives-local-failure @surface:admin @surface:public @surface:return @surface:webhook
  Rule: A returned Stripe payment survives a local Money failure
    Stripe may have returned real money before the local refund ledger can be
    written. The booking remains protected, a stale form cannot return the
    money twice, and Refresh completes the local record when Money recovers.

    @case:live-payments.stripe-refund-recovers
    Scenario: Stripe returns money while Money temporarily refuses the refund
      Given Stripe is configured with dedicated test credentials
      And the owner has published a priced listing
      When a separate visitor pays through Stripe Checkout
      And Stripe's signed webhook confirms the payment
      And the visitor retries the exact browser return
      Then the owner sees one attendee and the captured income once
      When the owner opens the same refund form in two windows
      And Money temporarily refuses to record refund transfers
      And the owner submits the first refund form
      Then Stripe shows the full amount returned
      And the owner is warned not to refund again
      And Refund and Delete are unavailable while Refresh remains reachable
      When the owner submits the stale second refund form
      Then Stripe still shows only the original returned amount
      And Money still has no refund entry
      When Money accepts refund transfers again
      And the owner refreshes the payment
      Then Money shows exactly one refund
      And the booking says the payment was refunded
      And Refund is unavailable while Delete is reachable
      And the owner's system map answers clean

  @rule:payments.live-square-refund-is-safe @surface:admin @surface:public @surface:return
  Rule: A Square refund reaches a safe durable result
    Square must apply the exact payment once and must never expose another send
    after its refund call may have landed.

    @case:live-payments.square-refund-safe
    Scenario: A Square payment is replayed and refunded safely
      Given Square is configured with dedicated sandbox credentials
      And the owner has published a priced listing
      When the Square sandbox completes a separate visitor's payment
      And the visitor retries the exact payment return
      Then the owner sees one attendee and the captured income once
      When the owner refreshes the exact payment
      And the owner submits its rendered refund form once
      Then the refund is either recorded or visibly waiting for observation
      And no second Refund action is available
      And destructive actions are unavailable while observation is unfinished
      And Refresh is reachable while observation is unfinished
      When the owner refreshes the payment without submitting Refund again
      Then the provider's returned amount and Money refund count do not grow
      And no second Refund action is available
      And the owner's system map answers clean

  @rule:payments.live-sumup-refund-is-safe @surface:admin @surface:public @surface:return @surface:webhook
  Rule: A SumUp callback and refund reach a safe durable result
    SumUp's genuine checkout callback is replayable, untrusted callback bodies
    are refused before a provider read, and its keyless refund cannot expose a
    second send while observation is unfinished.

    @case:live-payments.sumup-refund-safe
    Scenario: A SumUp payment is replayed and refunded safely
      Given SumUp is configured with dedicated sandbox credentials
      And the owner has published a priced listing
      When a separate visitor pays through SumUp's hosted checkout
      And the genuine checkout callback is delivered twice
      Then the owner sees one attendee and the captured income once
      When forged, oversized, empty and missing callback ids are delivered
      Then each receives the same fixed retryable refusal
      And the refused callbacks cause no additional SumUp read
      When the owner refreshes the exact payment
      And the owner submits its rendered refund form once
      Then the refund is either recorded or visibly waiting for observation
      And no second Refund action is available
      And destructive actions are unavailable while observation is unfinished
      And Refresh is reachable while observation is unfinished
      When the owner refreshes the payment without submitting Refund again
      Then the provider's returned amount and Money refund count do not grow
      And no second Refund action is available
      And the owner's system map answers clean

  @rule:payments.live-sumup-return-pending-is-waited @surface:public @surface:return @surface:webhook
  Rule: A SumUp return that lands before the payment is confirmed ends well
    SumUp can send the visitor home before it confirms the payment. The
    visitor is told the payment is not confirmed yet, and the page keeps
    checking for them on the same return. No error is recorded. When the
    timed checks run out, one click on Check again opens a fresh window.
    Once the payment is confirmed, the same return shows their booking.

    @case:live-payments.sumup-return-pending
    Scenario: A visitor returns before SumUp confirms the payment
      Given SumUp is configured with dedicated sandbox credentials
      And the owner has published a priced listing
      When a separate visitor goes to SumUp's hosted checkout
      And the visitor opens the payment return before paying
      Then the visitor is told the payment is not confirmed yet
      And the page keeps checking for the visitor
      And the page schedules its next check on the exact return
      And the page checks again by itself
      And no payment error is logged
      When the visitor opens the waiting page's last timed check
      Then only the visitor's click on Check again starts the checking again
      When the visitor pays on SumUp's hosted checkout
      And the genuine checkout callback is delivered twice
      And the visitor retries the exact payment return
      Then the visitor sees the booking confirmation
      And the owner sees one attendee and the captured income once
      And the owner's system map answers clean

  @rule:payments.live-invalidated-checkout-is-refunded @surface:admin @surface:public @surface:return @surface:webhook
  Rule: A checkout invalidated while the visitor pays is retained and refunded
    A listing can change after checkout begins. A later successful charge must
    not disappear merely because the booking can no longer be fulfilled.

    @case:live-payments.stripe-invalidated-checkout-refunded
    Scenario: The owner changes the price while a visitor is paying
      Given Stripe is configured with dedicated test credentials
      And a separate visitor has begun paying for a priced listing
      When the owner changes the listing price in another browser
      And the visitor completes Stripe Checkout
      And Stripe's signed webhook processes the payment
      Then the visitor is told their details were saved and payment refunded
      And the owner sees one retained No quantity booking
      And Stripe shows the exact captured amount returned
      And Money shows the payment and one refund netting to zero
      And Money shows no sale for the unfulfilled booking
      And the retained booking shows the system reason
    When the visitor retries the exact return
    Then there is still one retained booking and one refund
    And Stripe still shows only the original returned amount

  @rule:payments.live-plan-priced-in-months @surface:admin @surface:public @surface:return
  Rule: A site plan is sold in months and paid once with no site in the pool
    Quantity on a built-site plan buys months of one site's service, and a
    hidden monthly tier prices the assigned site's renewals. The site comes
    from the pool of assignable sites the owner has stocked, and this sandbox
    stocks none. The paid booking and its money stand, the buyer gets no
    site, and the owner's log records the empty pool so someone can repair
    it. The system map answers clean.

    @case:live-payments.stripe-plan-months
    Scenario: A visitor buys three units of a three-month site plan
      Given Stripe is configured with dedicated test credentials
      And the owner has published a monthly renewal tier
      And the owner has published a three-month site plan
      When a separate visitor pays for three units through Stripe Checkout
      And Stripe's signed webhook confirms the payment
      And the visitor retries the exact browser return
      Then the owner sees one attendee and the captured income once
      And the owner's log records the empty site pool
      And the owner's system map answers clean

  @rule:payments.live-plan-assigned-from-pool @surface:admin @surface:public @surface:return
  Rule: A plan purchase assigns a pre-built site from the owner's pool
    Assignment hands out a site the owner registered ahead of time, never
    one the purchase builds itself. A test app server can answer the Bunny
    API calls the assignment makes — the renewal pushes — from canned
    bodies, without touching the network. The purchase must then take the
    pooled site, credit it its months, and record no assignment incident.

    @case:live-payments.stripe-plan-pooled
    Scenario: A visitor's plan purchase takes the pooled site
      Given Stripe is configured with dedicated test credentials
      And the owner has published a monthly renewal tier
      And the owner has published a three-month site plan
      And the owner has registered an assignable built site
      When a separate visitor pays for three units through Stripe Checkout
      And Stripe's signed webhook confirms the payment
      And the visitor retries the exact browser return
      Then the owner sees one attendee and the captured income once
      And the owner's built-sites page shows the pooled site assigned with its credit
      And the owner's log records no lost site assignment
      And the owner's system map answers clean

  @rule:payments.live-complex-order-keeps-every-path @surface:admin @surface:public
  Rule: A complex order records every booking path
    The conversion must preserve the existing package, independent member and
    ordinary listing journey, including the exact per-listing income.

    Scenario Outline: A visitor completes a complex order using <provider>
      Given the owner has published a package, its members and a plain listing
      When a separate visitor submits them together using <provider>
      Then every requested booking path appears once
      And each listing shows its exact expected income

      Examples:
        | provider | case_id |
        | Free     | live-payments.complex-free |

      @surface:return
      Examples:
        | provider | case_id |
        | Stripe   | live-payments.complex-stripe |
        | Square   | live-payments.complex-square |
        | SumUp    | live-payments.complex-sumup |

  @rule:payments.live-stripe-subscription-lifecycle @surface:admin @surface:public @surface:return @surface:webhook
  Rule: A Stripe subscription starts with a trial period and stops on owner cancel
    A subscription listing charges the first payment today through Stripe
    Checkout in subscription mode, holds the recurring charge behind a trial
    for one period, bundles booked quantity into one recurring unit, blocks
    attendee deletion while live, and stops future charges without refunding
    when the owner cancels it.

    @case:live-payments.stripe-subscription-lifecycle
    Scenario: A visitor buys a subscription and the owner cancels it
      Given Stripe is configured with dedicated test credentials
      And the owner has published a monthly subscription listing
      When a separate visitor buys two units of the subscription through Stripe Checkout
      And Stripe's signed webhook confirms the payment
      And the visitor retries the exact browser return
      Then the owner sees one attendee and the captured income once
      And the Subscriptions page shows the active trial subscription for two units
      And Stripe shows the subscription trialing for two units
      And deleting the subscriber is blocked while the subscription is live
      When the owner cancels the subscription on the Subscriptions page
      Then the Subscriptions page shows the subscription cancelled
      And Stripe shows the subscription cancelled with no refund
      And the owner sees one attendee and the captured income once
      And the owner's system map answers clean

  @rule:payments.live-stripe-subscription-invalidated @surface:admin @surface:public @surface:return @surface:webhook
  Rule: An invalidated subscription checkout cancels the subscription and refunds today's charge
    If a listing price changes while a visitor completes subscription checkout,
    Stripe has already created a live subscription and charged the first
    invoice. The site must cancel the subscription on Stripe first, refund the
    first payment, and retain the zero-quantity booking.

    @case:live-payments.stripe-subscription-invalidated
    Scenario: The owner changes the price while a visitor pays for a subscription
      Given Stripe is configured with dedicated test credentials
      And a separate visitor has begun paying for a monthly subscription listing
      When the owner changes the listing price in another browser
      And the visitor completes Stripe Checkout
      And Stripe's signed webhook processes the payment
      Then the visitor is told their details were saved and payment refunded
      And the owner sees one retained No quantity booking
      And Stripe shows the subscription cancelled
      And Stripe shows the exact captured amount returned
      And the Subscriptions page shows the subscription cancelled
      And Money shows the payment and one refund netting to zero
      And Money shows no sale for the unfulfilled booking
      And the retained booking shows the system reason
      When the visitor retries the exact return
      Then there is still one retained booking and one refund
      And Stripe still shows only the original returned amount
      And the owner's system map answers clean

  @rule:payments.live-sealed-questions-and-receipt @surface:admin @surface:public @surface:return
  Rule: Sealed checkouts carry per-line and per-ticket answers and strip PII on settlement
    Booking, per-listing and per-ticket text answers travel inside the sealed
    checkout order without leaking plaintext PII into storage. Settlement
    reseals the row into a compact receipt while return replay keeps working,
    and lowering quantity raises a hidden-answers warning until the owner
    deletes those answers.

    Scenario Outline: A visitor completes a sealed checkout with per-ticket questions using <provider>
      Given <provider> is configured with dedicated sandbox credentials
      And the owner has published a priced listing with booking, listing and per-ticket questions
      When a separate visitor completes the two-ticket checkout with custom answers using <provider>
      Then the owner sees one attendee and the captured income once
      And the sealed checkout row was resealed into a receipt without buyer PII
      And the attendee page shows the booking, listing and per-ticket answers
      When the owner lowers the attendee's quantity to one
      Then the hidden answers warning appears on the attendee and attendees list
      When the owner deletes the hidden answers
      Then the hidden answers warning is gone
      And the owner's system map answers clean

      Examples:
        | provider | case_id |
        | Stripe   | live-payments.sealed-questions-stripe |
        | Square   | live-payments.sealed-questions-square |
        | SumUp    | live-payments.sealed-questions-sumup |

  @rule:payments.live-lost-sealed-order-reported @surface:admin @surface:public @surface:return @surface:webhook
  Rule: A paid checkout whose sealed order is missing reports a lost order without refunding
    When a sealed checkout bundle disappears before a paid checkout settles,
    the site refuses to guess or auto-refund. It records one deduplicated
    lost-order system note on the listing and keeps the callback retryable.

    @case:live-payments.stripe-lost-sealed-order
    Scenario: A Stripe checkout's sealed bundle is missing when the buyer pays
      Given Stripe is configured with dedicated test credentials
      And the owner has published a priced listing
      When a separate visitor begins checkout and the sealed order is lost before payment
      And the visitor completes the paid checkout after the sealed order is lost
      Then the visitor sees the payment verification failure
      And the listing carries one lost-order system note and no booking or refund was made
      When the visitor retries the exact browser return
      Then the listing still carries one lost-order system note and no refund
      And the owner's system map answers clean

    @case:live-payments.square-lost-sealed-order
    Scenario: A Square checkout's sealed bundle is missing when the buyer pays
      Given Square is configured with dedicated sandbox credentials
      And the owner has published a priced listing
      When a separate visitor begins checkout and the sealed order is lost before payment
      And the visitor completes the paid checkout after the sealed order is lost
      Then the visitor sees the payment verification failure
      And the listing carries one lost-order system note and no booking or refund was made
      When the visitor retries the exact payment return
      Then the listing still carries one lost-order system note and no refund
      And the owner's system map answers clean

  @rule:payments.live-cancel-sealed-checkout @surface:public @surface:return
  Rule: A cancelled sealed checkout offers a retry link only while its order exists
    Cancelling before payment never books or charges. While the sealed bundle
    still exists, the cancel page links back to the listing; once the bundle is
    gone, the cancel page drops the retry link instead of rendering a dead one.

    @case:live-payments.stripe-cancel-sealed-checkout
    Scenario: A visitor cancels Stripe Checkout before and after the sealed bundle is gone
      Given Stripe is configured with dedicated test credentials
      And the owner has published a priced listing
      When a separate visitor opens Stripe Checkout and cancels while the sealed order exists
      Then the cancel page offers a working retry link and creates no booking
      When the sealed order is removed and the visitor opens the same cancel link
      Then the cancel page offers no dead retry link
      And the owner's system map answers clean
