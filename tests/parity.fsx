#load "../src/playground/Promo.fs"
#load "../src/workspace/examples/Review.fs"
#load "../src/workspace/examples/Validation.fs"
#load "../src/workspace/examples/SaasPlanChange.fs"
#load "../src/workspace/examples/PullRequestTriage.fs"
#load "../src/workspace/examples/PartialRefund.fs"

open Promo
open Promo.OrderPromoPolicy

let checkScenarios preset decide scenarios expected =
    for (label, input), want in List.zip scenarios expected do
        let actual = decide input
        if actual <> want then failwithf "%s · %s: expected %A, received %A" preset label want actual
        printfn "%s · %s -> %A" preset label actual
    printfn "PASS %s: %d/%d scenarios" preset (List.length scenarios) (List.length expected)

let expected =
    [ Ok (AutoApproved 230m)
      Ok (AutoApproved 510m)
      Error (InvalidOrder "Order quantity must be deliverable (1–500)")
      Ok (AutoApproved 220.03m)
      Ok (AutoApproved 220m)
      Ok (NeedsReview (0.1201m, "Exceeds 12% channel policy threshold"))
      Ok (NeedsReview (0.14m, "Exceeds 12% channel policy threshold"))
      Ok (NeedsReview (0.1501m, "Exceeds 12% channel policy threshold"))
      Error (InvalidOrder "Order quantity must be deliverable (1–500)")
      Ok (AutoApproved 215m)
      Ok (NeedsReview (0.1501m, "Exceeds 15% channel policy threshold"))
      Ok (AutoApproved 900m)
      Ok (AutoApproved 225m)
      Error (InvalidOrder "Order quantity must be deliverable (1–500)")
      Error (InvalidOrder "Unknown sales channel")
      Error (InvalidOrder "Order total must be positive")
      Ok (Rejected "Negative discount") ]

checkScenarios "Order promo" decide samples expected

let midpoint = decide { Channel = "Direct"; DiscountPct = 0m; OrderTotal = 1.005m; Qty = 1 }
if midpoint <> Ok (AutoApproved 1.01m) then failwithf "Midpoint mismatch: %A" midpoint
printfn "Midpoint 1.005 -> %A" midpoint
printfn "PASS Order promo midpoint: 1/1 check"

let reviewExpected = [ Review.Ready; Review.Ready; Review.FinanceReview; Review.Hold ]
checkScenarios "Credit review" Review.OrderReview.decide Review.OrderReview.samples reviewExpected

let validationExpected =
    [ Ok (Validation.Accepted ("Paper", 2<Validation.item>))
      Error Validation.MissingProduct
      Error Validation.InvalidQuantity
      Error Validation.MissingProduct
      Ok (Validation.Accepted ("Paper", 500<Validation.item>))
      Error Validation.InvalidQuantity ]
checkScenarios "Validation railway" Validation.OrderValidation.decide Validation.OrderValidation.samples validationExpected

module Plan = SaasPlanChangePolicy

let planExpected =
    [ Plan.ImmediateUpgradeCharged 75m
      Plan.RequiresPoApproval 75m
      Plan.DowngradeScheduled 25m
      Plan.DowngradeOrSeatCapBlocked (6, 5)
      Plan.AnnualEarlyTerminationFee 0.82m
      Plan.RejectedChange "Active seats must be between 1 and 500"
      Plan.DowngradeOrSeatCapBlocked (26, 25)
      Plan.ImmediateUpgradeCharged 750m
      Plan.ImmediateUpgradeCharged 0m
      Plan.CancelAtPeriodEnd
      Plan.CancelAtPeriodEnd
      Plan.AnnualEarlyTerminationFee 399.50m
      Plan.AnnualEarlyTerminationFee 6.63m
      Plan.DowngradeScheduled 0m
      Plan.DowngradeScheduled 50m
      Plan.RejectedChange "Active seats must be between 1 and 500"
      Plan.RejectedChange "Remaining cycle days must be between 0 and 30"
      Plan.RejectedChange "Remaining cycle days must be between 0 and 30"
      Plan.RejectedChange "Card auto-charge limit cannot be negative"
      Plan.RejectedChange "Cancelled subscriptions must use reactivation flow"
      Plan.RejectedChange "Target plan must differ from current plan" ]

checkScenarios "SaaS plan change" Plan.decide Plan.samples planExpected

module Pr = PullRequestTriagePolicy

let triageExpected =
    [ Pr.AutoSquashMerge
      Pr.StandardMerge
      Pr.StagedMigrationMerge
      Pr.FastTrackMerge
      Pr.BlockedByFreeze "Release freeze active: only hotfixes may merge"
      Pr.RejectedPr "CI checks must pass before merge triage"
      Pr.RejectedPr "Changed lines must be between 1 and 5000"
      Pr.AutoSquashMerge
      Pr.StandardMerge
      Pr.AwaitingReviewers 1
      Pr.StandardMerge
      Pr.RejectedPr "Changed lines must be between 1 and 5000"
      Pr.RejectedPr "Approvals must be between 0 and 10"
      Pr.RejectedPr "Approvals must be between 0 and 10"
      Pr.AwaitingReviewers 1
      Pr.AwaitingReviewers 2
      Pr.HotfixBlocked "Hotfix requires an active incident ticket"
      Pr.HotfixBlocked "Hotfix requires an active incident ticket"
      Pr.AwaitingDbaReview
      Pr.AwaitingReviewers 1
      Pr.FastTrackMerge
      Pr.AwaitingDbaReview
      Pr.AwaitingReviewers 1
      Pr.StagedMigrationMerge ]

checkScenarios "Pull request triage" Pr.decide Pr.samples triageExpected

let refundExpected =
    [ Ok (PartialRefund.Approved 70m)
      Error PartialRefund.Frozen
      Error (PartialRefund.Rejected "Exceeds remaining balance")
      Error (PartialRefund.Rejected "Exceeds remaining balance")
      Error (PartialRefund.Rejected "Exceeds remaining balance")
      Error PartialRefund.InvalidAmounts
      Error PartialRefund.InvalidAmounts ]

checkScenarios "Partial refund" PartialRefund.decide PartialRefund.samples refundExpected
