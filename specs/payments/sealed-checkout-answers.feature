@story:payments.sealed-checkout-answers
@owner:payments @risk:high
@actor:organiser @actor:customer
@edition:managed @edition:self-hosted
Feature: Card checkout keeps typed answers sealed until payment settles
  When a buyer pays by card for tickets that ask written questions, the site
  seals the whole order and its typed answers in the database before sending
  the buyer to the payment provider. The provider holds only a token and no
  personal details. Once the payment settles, the booking and its answers land
  together, and a repeat payment notice or return-page visit stays settled
  without creating a second booking.

  @rule:payments.paid-checkout-keeps-typed-answers-until-settled
  @surface:public
  @surface:webhook
  @surface:admin
  Rule: Typed answers stay sealed out of provider metadata and land when payment settles
    While a card checkout is open, the provider metadata holds only the sealed
    order token and no booking exists yet. Once the provider confirms payment,
    every per-ticket answer appears on the booking.

    @case:sealed-checkout.paid-answers-land-when-payment-settles
    Scenario: A buyer pays by card for two tickets with per-ticket answers
      Given the site takes card payments and sells a Pottery for 25.00
      And the owner asks Pottery buyers to write "Pupil name" for each ticket they book
      When a visitor starts paying for 2 places on the Pottery, writing "Ava" and "Ben"
      Then the payment provider holds only the sealed-order token and no personal details
      And no booking exists yet on the Pottery
      When the payment provider confirms the payment
      Then the owner reads "Ava" for ticket 1 and "Ben" for ticket 2 on the Pottery booking

  @rule:payments.paid-return-page-still-serves-a-settled-order
  @surface:return
  @surface:webhook
  Rule: A settled card checkout answers repeat notices and the return page without re-booking
    Once payment has settled, a duplicate provider confirmation leaves the
    single booking untouched, and the buyer's return page still confirms their
    booking.

    @case:sealed-checkout.settled-return-and-replay-keep-one-booking
    Scenario: A repeat confirmation and return-page visit after a settled card checkout
      Given the site takes card payments and sells a Pottery for 25.00
      And the owner asks Pottery buyers to write "Pupil name" for each ticket they book
      And a visitor starts paying for 2 places on the Pottery, writing "Ava" and "Ben"
      And the payment provider confirms the payment
      When the payment provider confirms the payment again
      And the visitor opens the payment return page
      Then the Pottery still holds 1 booking with "Ava" and "Ben"
      And the payment return page confirms the booking
