module SaasPlanChangePolicy

type PlanTier = Starter | Pro | Enterprise | Cancelled

type PlanChangeInput =
    { CurrentPlan: PlanTier
      TargetPlan: PlanTier
      ActiveSeats: int
      RemainingDays: int
      CardAutoChargeLimitUsd: decimal
      HasAnnualCommitment: bool }

type PlanChangeRoute =
    | Upgrade of PlanChangeInput
    | Downgrade of PlanChangeInput
    | Cancellation of PlanChangeInput
    | Invalid of reason: string

type PlanChangeDecision =
    | RejectedChange of reason: string
    | AnnualEarlyTerminationFee of penaltyUsd: decimal
    | CancelAtPeriodEnd
    | DowngradeOrSeatCapBlocked of activeSeats: int * allowedSeats: int
    | RequiresPoApproval of proratedDeltaUsd: decimal
    | ImmediateUpgradeCharged of proratedDeltaUsd: decimal
    | DowngradeScheduled of nextCycleCreditUsd: decimal

module private Mechanics =
    let monthlyPrice tier =
        match tier with
        | Starter -> 49m
        | Pro -> 199m
        | Enterprise -> 799m
        | Cancelled -> 0m

    let isOutsideRange (minimum: int) (maximum: int) (value: int) =
        value < minimum || value > maximum

    let requiresReactivation (input: PlanChangeInput) = input.CurrentPlan = Cancelled
    let costsMoreThan currentPlan targetPlan = monthlyPrice targetPlan > monthlyPrice currentPlan

    let seatCap tier =
        match tier with
        | Starter -> 5
        | Pro -> 25
        | Enterprise -> 500
        | Cancelled -> 0

    let prorate monthlyAmount days = monthlyAmount * decimal days / 30m

    // Use explicit decimal rounding so midpoint behaviour agrees in .NET and Fable.
    let roundUsd amount =
        let rounded = System.Decimal.Floor (abs amount * 100m + 0.5m) / 100m
        if amount < 0m then -rounded else rounded

open Mechanics

/// @board why Reject invalid requests in order, then route cancellation and price changes to their own policies.
let triage (input: PlanChangeInput) : PlanChangeRoute =
    match input.TargetPlan with
    | _ when (input.ActiveSeats |> isOutsideRange 1 500) -> Invalid "Active seats must be between 1 and 500"
    | _ when (input.RemainingDays |> isOutsideRange 0 30) -> Invalid "Remaining cycle days must be between 0 and 30"
    | _ when input.CardAutoChargeLimitUsd < 0m -> Invalid "Card auto-charge limit cannot be negative"
    | _ when (input |> requiresReactivation) -> Invalid "Cancelled subscriptions must use reactivation flow"
    | target when target = input.CurrentPlan -> Invalid "Target plan must differ from current plan"
    | Cancelled -> Cancellation input
    | target when (target |> costsMoreThan input.CurrentPlan) -> Upgrade input
    | _ -> Downgrade input

/// @board why The new plan must fit occupied seats before Finance or the saved card can approve the charge.
let applyUpgrade (input: PlanChangeInput) : PlanChangeDecision =
    let allowedSeats = Mechanics.seatCap input.TargetPlan
    let priceDelta = Mechanics.monthlyPrice input.TargetPlan - Mechanics.monthlyPrice input.CurrentPlan
    let autoChargeLimit = input.CardAutoChargeLimitUsd
    let charge = Mechanics.prorate priceDelta input.RemainingDays |> Mechanics.roundUsd
    match input.ActiveSeats with
    | seats when seats > allowedSeats -> DowngradeOrSeatCapBlocked (seats, allowedSeats)
    | _ when charge > autoChargeLimit -> RequiresPoApproval charge
    | _ -> ImmediateUpgradeCharged charge

/// @board why Schedule the downgrade and its credit only when the lower tier can fit occupied seats.
let scheduleDowngrade (input: PlanChangeInput) : PlanChangeDecision =
    let allowedSeats = Mechanics.seatCap input.TargetPlan
    let priceDelta = Mechanics.monthlyPrice input.CurrentPlan - Mechanics.monthlyPrice input.TargetPlan
    match input.ActiveSeats with
    | seats when seats > allowedSeats -> DowngradeOrSeatCapBlocked (seats, allowedSeats)
    | _ -> DowngradeScheduled (Mechanics.prorate priceDelta input.RemainingDays |> Mechanics.roundUsd)

/// @board why Apply a 50% early termination fee only when an annual commitment has days left in the cycle.
let handleCancellation (input: PlanChangeInput) : PlanChangeDecision =
    let remainingValue = Mechanics.prorate (Mechanics.monthlyPrice input.CurrentPlan) input.RemainingDays
    match input.HasAnnualCommitment with
    | true when input.RemainingDays > 0 -> AnnualEarlyTerminationFee (remainingValue * 0.5m |> Mechanics.roundUsd)
    | _ -> CancelAtPeriodEnd

let decide (input: PlanChangeInput) : PlanChangeDecision =
    match input |> triage with
    | Upgrade change -> change |> applyUpgrade
    | Downgrade change -> change |> scheduleDowngrade
    | Cancellation change -> change |> handleCancellation
    | Invalid reason -> RejectedChange reason

module private Fixtures =
    let upgrade =
        { CurrentPlan = Starter; TargetPlan = Pro; ActiveSeats = 25; RemainingDays = 15
          CardAutoChargeLimitUsd = 75m; HasAnnualCommitment = false }
    let downgrade = { upgrade with CurrentPlan = Enterprise; TargetPlan = Starter; ActiveSeats = 5; RemainingDays = 1 }
    let cancellation = { upgrade with TargetPlan = Cancelled; RemainingDays = 1; HasAnnualCommitment = true }

/// @board samples
/// @board featured 1, 2, 3, 4, 5, 6
let samples : (string * PlanChangeInput) list =
    [ "Upgrade at the $75 card limit", Fixtures.upgrade
      "Upgrade one cent above the card limit", { Fixtures.upgrade with CardAutoChargeLimitUsd = 74.99m }
      "Schedule downgrade at the Starter seat cap", Fixtures.downgrade
      "Block downgrade one seat over the cap", { Fixtures.downgrade with ActiveSeats = 6 }
      "Annual cancellation with one day remaining", Fixtures.cancellation
      "Invalid seat count takes precedence", { Fixtures.upgrade with ActiveSeats = 0; RemainingDays = -1; CardAutoChargeLimitUsd = -0.01m }
      "Upgrade one seat over Pro cap takes precedence over PO", { Fixtures.upgrade with ActiveSeats = 26; CardAutoChargeLimitUsd = 0m }
      "Enterprise upgrade at 500 seats and 30 days", { Fixtures.upgrade with TargetPlan = Enterprise; ActiveSeats = 500; RemainingDays = 30; CardAutoChargeLimitUsd = 750m }
      "Zero days and a zero card limit", { Fixtures.upgrade with RemainingDays = 0; CardAutoChargeLimitUsd = 0m }
      "Annual cancellation at the cycle end", { Fixtures.cancellation with RemainingDays = 0 }
      "Monthly cancellation with days left", { Fixtures.cancellation with RemainingDays = 30; HasAnnualCommitment = false }
      "Annual Enterprise cancellation on day 30", { Fixtures.cancellation with CurrentPlan = Enterprise; RemainingDays = 30 }
      "Annual Pro cancellation rounds down to cents", { Fixtures.cancellation with CurrentPlan = Pro; RemainingDays = 2 }
      "Downgrade with zero remaining days", { Fixtures.downgrade with RemainingDays = 0 }
      "Downgrade with two days of credit", { Fixtures.downgrade with RemainingDays = 2 }
      "Reject 501 active seats", { Fixtures.upgrade with ActiveSeats = 501 }
      "Reject negative days before a negative card limit", { Fixtures.upgrade with RemainingDays = -1; CardAutoChargeLimitUsd = -0.01m }
      "Reject day 31", { Fixtures.upgrade with RemainingDays = 31 }
      "Reject a negative card limit", { Fixtures.upgrade with CardAutoChargeLimitUsd = -0.01m; CurrentPlan = Cancelled }
      "Cancelled subscriptions require reactivation", { Fixtures.upgrade with CurrentPlan = Cancelled; TargetPlan = Cancelled }
      "Reject same-tier change", { Fixtures.upgrade with TargetPlan = Starter } ]
