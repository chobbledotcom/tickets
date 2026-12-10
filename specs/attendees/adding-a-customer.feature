@story:attendees.adding-a-customer
@owner:attendees @risk:medium
@actor:organiser
@edition:managed @edition:self-hosted
@surface:admin
Feature: The organiser adds a customer by hand
  An organiser can add a customer from the Add Customer page. They choose
  what the customer is buying, enter the customer's details, and save. The
  customer then appears on the listing.

  @rule:attendees.a-customer-can-be-added-by-hand
  Rule: A customer can be added by hand
    The Add Customer page offers a quantity for each listing. A quantity of
    one or more books the listing. Saving opens the customer record, and the
    listing's attendee list names the customer.

    @case:add-customer.form-and-record
    Scenario: The organiser adds a customer
      Given the site sells a Pottery
      When the organiser adds "Alice Hart" as a customer for the Pottery
      Then the Pottery attendee list shows "Alice Hart"
