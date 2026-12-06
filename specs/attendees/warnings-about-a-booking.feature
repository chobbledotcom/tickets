@story:attendees.warnings-about-a-booking
@owner:attendees @risk:medium
@actor:organiser @actor:customer
@edition:managed @edition:self-hosted
Feature: Warnings about a booking stay visible until the booking is put right
  A booking can hold answers for tickets it no longer takes, or a parent
  listing without any of its add-on child listings. The site warns the
  organiser on the booking's page and in the attendees list summary. A warning
  cannot be dismissed; it clears only when the booking is put right or the
  hidden answers are deleted.

  @rule:attendees.lowering-places-hides-extra-ticket-answers
  @surface:admin
  Rule: Lowering places hides extra ticket answers and warns the organiser
    When a booking loses tickets, the answers for those tickets stop showing on
    the booking's answers table and a warning appears on both the booking page
    and the attendees list.

    @case:booking-warnings.lowering-quantity-hides-and-warns
    Scenario: The organiser lowers a two-ticket booking to one place
      Given the site sells a Pottery
      And the owner asks Pottery buyers to write "Pupil name" for each ticket they book
      And a visitor books 2 places on the Pottery, writing "Ava" and "Ben"
      When the organiser changes the Pottery booking to 1 place
      Then the Pottery booking page warns that 1 answer is for a ticket that is no longer booked
      And the Pottery booking page shows "Ava" for ticket 1 and hides ticket 2
      And the attendees list shows a warning summary naming "Casey Buyer"
  @rule:attendees.raising-places-shows-hidden-answers-again
  @surface:admin
  Rule: Raising places again brings hidden answers back and clears the warning
    Hidden answers stay stored while the tickets are unbooked. Raising the
    quantity back restores them without losing what the buyer wrote and clears
    the warning everywhere.

    @case:booking-warnings.raising-quantity-restores-hidden-answers
    Scenario: The organiser raises a lowered booking back to two places
      Given the site sells a Pottery
      And the owner asks Pottery buyers to write "Pupil name" for each ticket they book
      And a visitor books 2 places on the Pottery, writing "Ava" and "Ben"
      And the organiser changes the Pottery booking to 1 place
      When the organiser changes the Pottery booking to 2 places
      Then the Pottery booking page shows no warnings
      And the owner reads "Ava" for ticket 1 and "Ben" for ticket 2 on the Pottery booking
      And the attendees list shows no warning summary

  @rule:attendees.deleting-hidden-answers-needs-the-attendees-name
  @surface:admin
  Rule: Deleting hidden answers requires typing the attendee's exact name
    Hidden answers are deleted for good only when the organiser confirms by
    typing the attendee's exact name. A mismatch keeps the hidden answers and
    the warning in place.

    @case:booking-warnings.wrong-name-keeps-hidden-answers
    Scenario: The organiser types the wrong attendee name on the delete page
      Given the site sells a Pottery
      And the owner asks Pottery buyers to write "Pupil name" for each ticket they book
      And a visitor books 2 places on the Pottery, writing "Ava" and "Ben"
      And the organiser changes the Pottery booking to 1 place
      When the organiser deletes the hidden answers on the Pottery booking typing "Wrong Name"
      Then the organiser is told the attendee name does not match
      And the Pottery booking page warns that 1 answer is for a ticket that is no longer booked

    @case:booking-warnings.matching-name-deletes-hidden-answers
    Scenario: The organiser types the attendee's exact name to delete hidden answers
      Given the site sells a Pottery
      And the owner asks Pottery buyers to write "Pupil name" for each ticket they book
      And a visitor books 2 places on the Pottery, writing "Ava" and "Ben"
      And the organiser changes the Pottery booking to 1 place
      When the organiser deletes the hidden answers on the Pottery booking typing "Casey Buyer"
      Then the organiser is told the hidden answers were deleted
      And the Pottery booking page shows no warnings
      When the organiser changes the Pottery booking to 2 places
      Then the Pottery booking page shows "Ava" for ticket 1 and no answer for ticket 2

  @rule:attendees.booking-a-parent-without-an-add-on-warns-the-organiser
  @surface:admin
  Rule: A parent listing booked without any of its add-ons raises a warning
    When an organiser books a parent listing without any of its child add-ons,
    both the booking page and the attendees list warn them until a child
    add-on is added.

    @case:booking-warnings.parent-without-child-warns-until-added
    Scenario: Adding a child add-on clears the parent-without-child warning
      Given a Festival sold with a Tent that can also be bought on its own
      And the organiser booked Bo onto the Festival
      Then Bo's booking page warns that Festival needs one of its child listings booked too
      And the attendees list shows a warning summary naming "Bo"
      When the organiser adds 1 place on the Tent to Bo's booking
      Then Bo's booking page shows no warnings
      And the attendees list shows no warning summary
