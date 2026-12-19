module PullRequestTriagePolicy

type PullRequestInput =
    { ChangedLines: int
      Approvals: int
      CiPassed: bool
      IsHotfix: bool
      HasIncidentTicket: bool
      TouchesDbMigration: bool
      DbaApproved: bool
      ReleaseFreezeActive: bool }

type MergeRoute =
    | HotfixTrack of PullRequestInput
    | MigrationTrack of PullRequestInput
    | StandardTrack of PullRequestInput
    | Frozen of reason: string
    | Invalid of reason: string

type MergeDecision =
    | RejectedPr of reason: string
    | BlockedByFreeze of reason: string
    | HotfixBlocked of reason: string
    | AwaitingDbaReview
    | AwaitingReviewers of needed: int
    | FastTrackMerge
    | StagedMigrationMerge
    | AutoSquashMerge
    | StandardMerge

module private ReviewMechanics =
    let isOutsideRange (minimum: int) (maximum: int) (value: int) =
        value < minimum || value > maximum

    let hasNotPassedCi (pr: PullRequestInput) = not pr.CiPassed
    let isMissingIncidentTicket (pr: PullRequestInput) = not pr.HasIncidentTicket
    let isMissingDbaApproval (pr: PullRequestInput) = not pr.DbaApproved
    let requiresDbaApproval (pr: PullRequestInput) =
        pr.TouchesDbMigration && isMissingDbaApproval pr

    let hasFewerApprovalsThan (required: int) (pr: PullRequestInput) =
        pr.Approvals < required

    let requiredApprovals (largeChangeThreshold: int) (changedLines: int) =
        if changedLines > largeChangeThreshold then 2 else 1

open ReviewMechanics

/// @board why Require valid counts and passing CI before routing, and let hotfixes proceed to review during a release freeze.
let triage (input: PullRequestInput) : MergeRoute =
    match input with
    | pr when (pr.ChangedLines |> isOutsideRange 1 5000) ->
        Invalid "Changed lines must be between 1 and 5000"
    | pr when (pr.Approvals |> isOutsideRange 0 10) ->
        Invalid "Approvals must be between 0 and 10"
    | pr when (pr |> hasNotPassedCi) ->
        Invalid "CI checks must pass before merge triage"
    | pr when pr.IsHotfix -> HotfixTrack pr
    | pr when pr.ReleaseFreezeActive ->
        Frozen "Release freeze active: only hotfixes may merge"
    | pr when pr.TouchesDbMigration -> MigrationTrack pr
    | pr -> StandardTrack pr

/// @board why Fast-track incident hotfixes after one approval and require DBA sign-off when they touch a migration.
let evaluateHotfix (input: PullRequestInput) : MergeDecision =
    match input with
    | pr when (pr |> isMissingIncidentTicket) ->
        HotfixBlocked "Hotfix requires an active incident ticket"
    | pr when (pr |> requiresDbaApproval) -> AwaitingDbaReview
    | pr when (pr |> hasFewerApprovalsThan 1) -> AwaitingReviewers (1 - pr.Approvals)
    | _ -> FastTrackMerge

/// @board why Stage database migrations after DBA sign-off and review, with two approvals for changes over 400 lines.
let evaluateMigration (input: PullRequestInput) : MergeDecision =
    let required = input.ChangedLines |> requiredApprovals 400

    match input with
    | pr when (pr |> isMissingDbaApproval) -> AwaitingDbaReview
    | pr when (pr |> hasFewerApprovalsThan required) -> AwaitingReviewers (required - pr.Approvals)
    | _ -> StagedMigrationMerge

/// @board why Require two approvals for changes over 400 lines and auto-squash reviewed changes of up to 100 lines.
let evaluateStandard (input: PullRequestInput) : MergeDecision =
    let required = input.ChangedLines |> requiredApprovals 400

    match input with
    | pr when (pr |> hasFewerApprovalsThan required) -> AwaitingReviewers (required - pr.Approvals)
    | pr when pr.ChangedLines <= 100 -> AutoSquashMerge
    | _ -> StandardMerge

let decide (input: PullRequestInput) : MergeDecision =
    match input |> triage with
    | HotfixTrack pr -> pr |> evaluateHotfix
    | MigrationTrack pr -> pr |> evaluateMigration
    | StandardTrack pr -> pr |> evaluateStandard
    | Frozen reason -> BlockedByFreeze reason
    | Invalid reason -> RejectedPr reason

let private standardPr : PullRequestInput =
    { ChangedLines = 100
      Approvals = 1
      CiPassed = true
      IsHotfix = false
      HasIncidentTicket = false
      TouchesDbMigration = false
      DbaApproved = false
      ReleaseFreezeActive = false }

let private frozenHotfixMigration =
    { standardPr with
        ChangedLines = 401
        IsHotfix = true
        HasIncidentTicket = true
        TouchesDbMigration = true
        DbaApproved = true
        ReleaseFreezeActive = true }

/// @board samples
/// @board featured 1, 2, 3, 4, 5, 6
let samples : (string * PullRequestInput) list =
    [ ("100 lines with approval auto-squash", standardPr)
      ("101 lines with approval merge normally", { standardPr with ChangedLines = 101 })
      ("401-line migration qualifies for staged merge with two approvals and DBA sign-off",
       { standardPr with ChangedLines = 401; Approvals = 2; TouchesDbMigration = true; DbaApproved = true })
      ("Hotfix migration with ticket and DBA sign-off merges during freeze", frozenHotfixMigration)
      ("Freeze blocks a non-hotfix migration before review",
       { standardPr with ReleaseFreezeActive = true; TouchesDbMigration = true; Approvals = 0 })
      ("Failing CI blocks a hotfix during freeze", { frozenHotfixMigration with CiPassed = false })
      ("0 lines fail before invalid approvals and failing CI",
       { frozenHotfixMigration with ChangedLines = 0; Approvals = -1; CiPassed = false })
      ("1 changed line is valid", { standardPr with ChangedLines = 1 })
      ("400 lines need only one approval", { standardPr with ChangedLines = 400 })
      ("401 lines with one approval need one more", { standardPr with ChangedLines = 401 })
      ("5000 lines and 10 approvals are valid", { standardPr with ChangedLines = 5000; Approvals = 10 })
      ("5001 lines are invalid", { standardPr with ChangedLines = 5001; Approvals = 10 })
      ("-1 approvals fail before failing CI", { frozenHotfixMigration with Approvals = -1; CiPassed = false })
      ("11 approvals are invalid", { standardPr with Approvals = 11 })
      ("0 approvals block auto-squash", { standardPr with Approvals = 0 })
      ("401 lines with zero approvals need two more", { standardPr with ChangedLines = 401; Approvals = 0 })
      ("Frozen hotfix without ticket is blocked before DBA or reviewer checks",
       { frozenHotfixMigration with HasIncidentTicket = false; DbaApproved = false; Approvals = 0 })
      ("DBA sign-off cannot replace a missing incident ticket during freeze",
       { frozenHotfixMigration with HasIncidentTicket = false })
      ("Frozen hotfix with ticket waits for DBA before reviewers",
       { frozenHotfixMigration with DbaApproved = false; Approvals = 0 })
      ("Frozen hotfix with ticket and DBA sign-off still needs one approval",
       { frozenHotfixMigration with Approvals = 0 })
      ("Frozen hotfix without a migration does not require DBA sign-off",
       { frozenHotfixMigration with TouchesDbMigration = false; DbaApproved = false })
      ("Migration waits for DBA before reviewers",
       { standardPr with ChangedLines = 401; Approvals = 0; TouchesDbMigration = true })
      ("401-line migration with DBA sign-off needs one more approval",
       { standardPr with ChangedLines = 401; TouchesDbMigration = true; DbaApproved = true })
      ("400-line migration with DBA sign-off needs only one approval",
       { standardPr with ChangedLines = 400; TouchesDbMigration = true; DbaApproved = true }) ]
