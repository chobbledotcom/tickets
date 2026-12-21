----------------------- MODULE StockKitReservations -----------------------
\* Two bookings share three lamps and four leads. One kit needs one lamp
\* and two leads. If only three leads are free, a request for two kits
\* must reserve nothing. Staff can still reserve the lamps alone.
EXTENDS Apalache, Integers, ModelRules, StockKitReservationsData

\* scripts/verify-models/stock-allocations.ts calls changeReservation with
\* a current reservationKey on a production schema. It calls createStockHold
\* for two lamps. It calls reviewReservation before a transfer and submits
\* only a successful review. It reads live holds, both stock items and all
\* reservation rows before and after each command. A and B
\* are bookings 1 and 2. Each has one ticket. Neither item has a listing link.
\* The producer sums active quantities by item and booking. It also counts
\* all rows and sums units in cancelled rows. A version is the item revision.
\* The fixture supplies the quantities on hand and the kit ratio. The rules
\* below derive the expected changes independently of the production guard.
\* The samples use serial commands, one undated slot, one required part,
\* at most one live row per item and booking, and one hold within its dates.
\* They do not check expiry, row identity, nested kits, locks or crash recovery.
\* Separate form tests cover dates and concurrent requests.
VARIABLES
  \* Units set aside in the two batches, by booking. A reservation does not
  \* remove those units from the shelf. Zero means no live reservation.
  \* Held lamps belong to neither booking until a transfer succeeds.
  \* @typeAlias: quantities = { held: Int, lampA: Int, lampB: Int, leadA: Int, leadB: Int };
  \* @type: $quantities;
  reserved,
  \* Model evidence, not a stored flag. A later success cannot hide a fault.
  \* @type: Bool;
  intact

\* == defines a rule. Before and After keep the two bookings separate.
\* The right total alone can hide a reservation for the wrong customer.
\* @type: ($commandFactsFact) => $quantities;
Before(f) == [held |-> f.beforeHeld, lampA |-> f.beforeLampA, lampB |-> f.beforeLampB,
              leadA |-> f.beforeLeadA, leadB |-> f.beforeLeadB]
\* @type: ($commandFactsFact) => $quantities;
After(f) == [held |-> f.afterHeld, lampA |-> f.afterLampA, lampB |-> f.afterLampB,
             leadA |-> f.afterLeadA, leadB |-> f.afterLeadB]

\* No booking can owe units. The bookings together cannot exceed either batch.
\* @type: ($quantities) => Bool;
WithinStock(q) ==
  /\ q.held >= 0 /\ q.lampA >= 0 /\ q.lampB >= 0
  /\ q.held + q.lampA + q.lampB <= 3
  /\ q.leadA >= 0 /\ q.leadB >= 0 /\ q.leadA + q.leadB <= 4

\* Check all source observations, even those that no safe step can select.
\* A cancellation names the entire live row of the selected booking and item.
Sources ==
  /\ TwoBookingSample(CommandFacts)
  /\ \A f \in CommandFacts :
       /\ f.requested \in 1..4
       /\ f.action \in {"kit", "lamp", "lead", "cancelLamp", "cancelLead", "hold", "transfer"}
       /\ (f.action = "transfer" => f.requested = f.beforeHeld)
       /\ f.beforeAvailable /\ f.beforeLampStock = 3 /\ f.beforeLeadStock = 4
       /\ WithinStock(Before(f))
       /\ (f.action = "cancelLamp" =>
             f.requested = (IF f.booking = 1 THEN f.beforeLampA ELSE f.beforeLampB))
       /\ (f.action = "cancelLead" =>
             f.requested = (IF f.booking = 1 THEN f.beforeLeadA ELSE f.beforeLeadB))

\* Positive changes reserve units. Negative changes release only the selected
\* row. The kit multiplier applies only to leads, not to a lamp on its own.
\* @type: ($commandFactsFact) => Int;
Lamps(f) == CASE f.action \in {"kit", "lamp", "transfer"} -> f.requested
              [] f.action = "cancelLamp" -> 0 - f.requested
              [] OTHER -> 0
\* @type: ($commandFactsFact) => Int;
Leads(f) == CASE f.action \in {"kit", "transfer"} -> 2 * f.requested
              [] f.action = "lead" -> f.requested
              [] f.action = "cancelLead" -> 0 - f.requested
              [] OTHER -> 0

\* Apply the whole request to the selected booking before the capacity test.
\* @type: ($commandFactsFact) => $quantities;
Requested(f) ==
  [held |-> CASE f.action = "hold" -> f.beforeHeld + f.requested
              [] f.action = "transfer" -> 0
              [] OTHER -> f.beforeHeld,
   lampA |-> f.beforeLampA + (IF f.booking = 1 THEN Lamps(f) ELSE 0),
   lampB |-> f.beforeLampB + (IF f.booking = 2 THEN Lamps(f) ELSE 0),
   leadA |-> f.beforeLeadA + (IF f.booking = 1 THEN Leads(f) ELSE 0),
   leadB |-> f.beforeLeadB + (IF f.booking = 2 THEN Leads(f) ELSE 0)]

\* A kit adds two rows or none. Only a successful transfer ends a hold.
\* A cancellation keeps its row in history. It cannot restore a hold.
\* Each changed batch gains one revision. A refusal changes neither batch.
\* @type: ($commandFactsFact) => Bool;
AllOrNone(f) ==
  LET goal == Requested(f)
      fits == WithinStock(goal)
      cancel == f.action \in {"cancelLamp", "cancelLead"}
      added == CASE f.action \in {"kit", "transfer"} -> 2
                 [] f.action = "hold" -> 0
                 [] OTHER -> 1
  IN /\ f.outcome = (IF fits THEN "written" ELSE "refused")
     /\ After(f) = (IF fits THEN goal ELSE Before(f))
     /\ f.afterRows = f.beforeRows + (IF fits /\ ~cancel THEN added ELSE 0)
     /\ f.afterCancelled = f.beforeCancelled + (IF cancel THEN f.requested ELSE 0)
     /\ f.afterLampVersion = f.beforeLampVersion + (IF fits /\ Lamps(f) /= 0 THEN 1 ELSE 0)
     /\ f.afterLeadVersion = f.beforeLeadVersion + (IF fits /\ Leads(f) /= 0 THEN 1 ELSE 0)
     /\ f.afterAvailable
     /\ f.afterLampStock = f.beforeLampStock /\ f.afterLeadStock = f.beforeLeadStock

\* Start after stock setup and before the first reservation.
Init ==
  /\ reserved := [held |-> 0, lampA |-> 0, lampB |-> 0, leadA |-> 0, leadB |-> 0]
  /\ intact := TRUE

\* The model permits any observation with these live quantities, not just
\* the first. A prime names the value after the step. Keep even a bad result.
Observe ==
  \E f \in CommandFacts :
    /\ Before(f) = reserved
    /\ reserved' := After(f)
    /\ intact' := ChecksStillPass(intact, AllOrNone(f))

\* A request can occur or stock can stay idle. No rule promises progress.
Next == Observe \/ UNCHANGED <<reserved, intact>>

\* Check the start and one step from every safe state. Both batches must
\* stay within capacity and every selected result must match the whole request.
Safety ==
  /\ reserved \in [held: 0..3, lampA: 0..3, lampB: 0..3, leadA: 0..4, leadB: 0..4]
  /\ WithinStock(reserved)
  /\ intact = TRUE
  /\ Sources
=============================================================================
