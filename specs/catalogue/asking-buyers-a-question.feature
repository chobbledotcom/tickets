@story:catalogue.asking-buyers-a-question
@owner:catalogue @risk:medium
@actor:organiser @actor:customer
@edition:managed @edition:self-hosted
@surface:admin
Feature: An owner decides what buyers are asked
  Booking can ask the buyer a question — a choice between answers the owner
  wrote, or a box for the buyer's own words. The owner decides which listings
  ask it, reads what each buyer said, and can take a question away again by
  typing its text to confirm.

  @rule:catalogue.a-question-is-asked-only-where-it-is-assigned
  @surface:public
  Rule: A question is asked only where the owner assigned it
    Assigning a question to one listing does not put it on the others. A buyer
    booking anything else is not asked.

    @case:buyer-questions.asked-on-the-assigned-listing-only
    Scenario: Two listings, one question
      Given the site sells a Pottery
      And the site sells a Kiln
      And the owner asks Pottery buyers "Collection day?" offering Saturday or Sunday
      Then a visitor booking the Pottery is offered "Collection day?" with Saturday and Sunday
      And a visitor booking the Kiln is not asked "Collection day?"

  @rule:catalogue.moving-an-answer-changes-only-that-question
  @surface:admin
  @surface:public
  Rule: Moving an answer changes the order on that question alone
    The owner adds an answer and moves it to the top of its question's page.
    The booking page then offers the answers in that new order, the other
    question's answers stay exactly as they were, and the answer that sits
    first is offered no way to move further up.

    @case:buyer-questions.moved-answer-reorders-one-question
    Scenario: The owner adds an answer and moves it to the top
      Given the site sells a Pottery
      And the site sells a Kiln
      And the owner asks Pottery buyers "Collection day?" offering Saturday or Sunday
      And the owner also asks Kiln buyers "Shuttle?" offering Morning or Evening
      When the owner adds "Friday" to "Collection day?" and moves it to the top
      Then a visitor booking the Pottery sees "Collection day?" offering "Friday, Saturday, Sunday" in that order
      And a visitor booking the Kiln sees "Shuttle?" offering "Morning, Evening" in that order
      And "Friday" offers no move up on the question's page

  @rule:catalogue.a-buyers-own-words-reach-the-owner
  @surface:public
  Rule: A buyer's own words reach the owner
    A written question has no answers to offer — the buyer types whatever they
    like, and the owner reads it back against that booking. Because there is
    nothing to choose from, the site refuses to add answer choices to one.

    @case:buyer-questions.a-typed-answer-is-kept
    Scenario: A buyer writes their own answer
      Given the site sells a Pottery
      And the owner asks Pottery buyers to write "Anything we should know?"
      When a visitor books the Pottery answering "I will arrive late"
      Then the owner reads "I will arrive late" against that booking

    @case:buyer-questions.a-written-question-offers-no-choices
    Scenario: A written question's page offers no choices to manage
      Given the owner asks buyers to write "Anything we should know?"
      Then the owner is offered no way to add answer choices

  @rule:catalogue.a-question-can-ask-once-for-each-listing
  @surface:admin
  @surface:public
  Rule: A written question can ask once for each listing
    A parent booking several things in one order can answer for each of them.
    The question shows one box under each listing, and the owner reads each
    answer beside the listing it belongs to.

    @case:buyer-questions.a-name-for-each-listing
    Scenario: A parent names a pupil for each of two things
      Given the site sells a Pottery
      And the site sells a Kiln
      And the owner asks Pottery and Kiln buyers to write "Pupil name" for each listing they book
      When a visitor books the Pottery and the Kiln together, writing "Ava" for the Pottery and "Ben" for the Kiln
      Then the owner reads "Ava" for the Pottery and "Ben" for the Kiln on that booking

  @rule:catalogue.a-question-can-ask-once-for-each-ticket
  @surface:admin
  @surface:public
  Rule: A written question can ask once for each ticket
    A buyer booking several tickets of one listing answers separately for each
    ticket. The owner reads each ticket's answer on the booking page and in the
    list download.

    @case:buyer-questions.a-name-for-each-ticket
    Scenario: A parent names a pupil for each of two tickets
      Given the site sells a Pottery
      And the owner asks Pottery buyers to write "Pupil name" for each ticket they book
      When a visitor books 2 places on the Pottery, writing "Ava" and "Ben"
      Then the owner reads "Ava" for ticket 1 and "Ben" for ticket 2 on the Pottery booking
      And the list download for Pottery holds "Ava" and "Ben"

  @rule:catalogue.organiser-can-edit-line-answers-keeping-originals
  @surface:admin
  Rule: Editing or removing a listing keeps what the buyer wrote at booking
    Changing a listing's answer on the booking form saves the new answer and
    still notes what the buyer typed at booking. Removing a listing that holds
    answers asks the organiser to confirm deleting those answers first, and
    still keeps what was written at booking as no longer booked.

    @case:buyer-questions.editing-a-line-answer-keeps-what-was-written-at-booking
    Scenario: The organiser edits one listing's answer on a two-listing booking
      Given the site sells a Pottery
      And the site sells a Kiln
      And the owner asks Pottery and Kiln buyers to write "Pupil name" for each listing they book
      And a visitor books the Pottery and the Kiln together, writing "Ava" for the Pottery and "Ben" for the Kiln
      When the organiser edits the Pottery answer on that booking to "Amelia"
      Then the booking page shows "Amelia" for the Pottery and notes that it was "Ava" at booking

    @case:buyer-questions.removing-an-answered-listing-needs-confirmation
    Scenario: Removing an answered listing asks for confirmation before deleting its answers
      Given the site sells a Pottery
      And the site sells a Kiln
      And the owner asks Pottery and Kiln buyers to write "Pupil name" for each listing they book
      And a visitor books the Pottery and the Kiln together, writing "Ava" for the Pottery and "Ben" for the Kiln
      When the organiser removes the Kiln from that booking without confirming its answers
      Then the organiser is told that a removed listing still has answers
      When the organiser removes the Kiln from that booking and confirms deleting its answers
      Then the booking page shows "Ben" for the Kiln as no longer booked

  @rule:catalogue.taking-a-question-away-needs-its-exact-text
  Rule: Taking a question away needs its exact text
    Deleting a question is deliberate: the owner types the question's text to
    confirm. Text that does not match changes nothing, and buyers go on being
    asked. Once it matches, the question is gone and buyers are not asked
    again.

    @case:buyer-questions.wrong-text-changes-nothing
    Scenario: The owner types the wrong text
      Given the site sells a Pottery
      And the owner asks Pottery buyers "Collection day?" offering Saturday or Sunday
      When the owner takes the question away, typing "Collection date?"
      Then the owner is told the question's text does not match
      And a visitor booking the Pottery is offered "Collection day?" with Saturday and Sunday

    @case:buyer-questions.gone-once-the-text-matches
    Scenario: The owner types the exact text
      Given the site sells a Pottery
      And the owner asks Pottery buyers "Collection day?" offering Saturday or Sunday
      When the owner takes the question away, typing "Collection day?"
      Then the owner is told the question is deleted
      And a visitor booking the Pottery is not asked "Collection day?"

  @rule:catalogue.a-picture-in-a-question-shows-where-it-is-answered
  @surface:admin
  Rule: A picture in a question shows wherever the organiser answers it
    The booking's own form shows the question with its picture beside the
    answer box, and the picture stays when the site refuses the save.

    @case:buyer-questions.the-edit-form-shows-the-picture
    Scenario: The organiser edits a booking for a listing that asks with a picture
      Given the site sells a Pottery
      And the owner asks Pottery buyers a question with a picture called "SizePoster" in it
      And the organiser booked Bo onto the Pottery
      When the organiser opens the edit page for Bo's booking
      Then the question shows the "SizePoster" picture
      And the answer control can still be used

    @case:buyer-questions.a-refused-edit-still-shows-the-picture
    Scenario: The organiser sends the form without a name
      Given a Cabin that is booked 1 day at a time, with room for 1 place a day
      And the owner asks Cabin buyers a question with a picture called "SizePoster" in it
      And the organiser booked Bo onto the Cabin starting today
      When the organiser opens the edit page for Bo's booking
      And the organiser sends the form without a name
      Then the organiser is told to enter a name
      And the question still shows the "SizePoster" picture
