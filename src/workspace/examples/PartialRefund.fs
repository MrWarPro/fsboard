module PartialRefund

type DisputeStatus = NoDispute | ChargebackPending

type RefundRequest =
    { OrderPaid: decimal
      AlreadyRefunded: decimal
      RequestedRefund: decimal
      Dispute: DisputeStatus }

type RefundError = InvalidAmounts | Rejected of reason: string | Frozen
type RefundDecision = Approved of amount: decimal

module private RefundMechanics =
    let hasInvalidAmounts (request: RefundRequest) =
        request.OrderPaid <= 0m || request.RequestedRefund <= 0m ||
        request.AlreadyRefunded < 0m || request.AlreadyRefunded > request.OrderPaid

    let exceedsRemainingBalance (request: RefundRequest) =
        request.RequestedRefund > request.OrderPaid - request.AlreadyRefunded

open RefundMechanics

/// @board why Avoid over-refunding
let checkRefundLimit (request: RefundRequest) : Result<RefundRequest, RefundError> =
    match request with
    | _ when (request |> hasInvalidAmounts) -> Error InvalidAmounts
    | _ when (request |> exceedsRemainingBalance) -> Error (Rejected "Exceeds remaining balance")
    | _ -> Ok request

/// @board why Avoid a double refund
let checkDispute (request: RefundRequest) : Result<RefundRequest, RefundError> =
    match request.Dispute with
    | ChargebackPending -> Error Frozen
    | NoDispute -> Ok request

/// @board why Both checks must pass
let approveRefund (request: RefundRequest) : RefundDecision =
    Approved request.RequestedRefund

let decide (request: RefundRequest) : Result<RefundDecision, RefundError> =
    request
    |> checkRefundLimit
    |> Result.bind checkDispute
    |> Result.map approveRefund

module private Fixtures =
    let exact =
        { OrderPaid = 100m; AlreadyRefunded = 30m; RequestedRefund = 70m; Dispute = NoDispute }

/// @board samples
/// @board featured 1, 2, 3, 4, 5, 6
let samples : (string * RefundRequest) list =
    [ "$70 · No dispute", Fixtures.exact
      "$70 · Pending", { Fixtures.exact with Dispute = ChargebackPending }
      "$75 · Pending", { Fixtures.exact with RequestedRefund = 75m; Dispute = ChargebackPending }
      "$75 · No dispute", { Fixtures.exact with RequestedRefund = 75m }
      "$70.01 · No dispute", { Fixtures.exact with RequestedRefund = 70.01m }
      "$0 · Invalid request", { Fixtures.exact with RequestedRefund = 0m }
      "Refunded more than paid", { Fixtures.exact with AlreadyRefunded = 101m } ]
