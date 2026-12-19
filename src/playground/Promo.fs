module Promo

open System

type OrderInput = { Channel: string; DiscountPct: decimal; OrderTotal: decimal; Qty: int }
type ValidationError = InvalidOrder of string
type PromoDecision = AutoApproved of decimal | NeedsReview of decimal * string | Rejected of string
type SalesChannel = Direct | Retail | Partner

module private OrderMechanics =
    let parseChannel (raw: string) =
        match raw.Trim().ToLowerInvariant() with
        | "direct" | "web" -> Some Direct
        | "retail" -> Some Retail
        | "partner" -> Some Partner
        | _ -> None

    let isOutsideRange (minimum: int) (maximum: int) (value: int) =
        value < minimum || value > maximum

    let hasNonPositiveTotal (input: OrderInput) = input.OrderTotal <= 0m
    let hasNegativeDiscount pct = pct < 0m
    let hasDiscountAbove limit pct = pct > limit
    let settleNetTotal total pct =
        let capped = min (total * pct) 100m
        // Explicit decimal arithmetic preserves away-from-zero rounding on .NET and Fable.
        let net = total - capped
        let magnitude = abs net
        let whole = Decimal.Floor magnitude
        let cents = Decimal.Floor ((magnitude - whole) * 100m + 0.5m)
        let rounded = whole + cents / 100m
        if net < 0m then -rounded else rounded

module OrderPromoPolicy =
    open OrderMechanics

    type ValidatedOrder = private ValidatedOrder of SalesChannel * OrderInput
    let private salesChannel (ValidatedOrder (ch, _)) = ch
    let private orderData (ValidatedOrder (_, data)) = data

    /// @board why Normalize the channel and validate fulfillment facts before applying any discount policy.
    let validateOrder (input: OrderInput) : Result<ValidatedOrder, ValidationError> =
        match input.Channel |> parseChannel with
        | None -> Error (InvalidOrder "Unknown sales channel")
        | Some _ when (input.Qty |> isOutsideRange 1 500) ->
            Error (InvalidOrder "Order quantity must be deliverable (1–500)")
        | Some _ when (input |> hasNonPositiveTotal) ->
            Error (InvalidOrder "Order total must be positive")
        | Some ch -> Ok (ValidatedOrder (ch, input))

    /// @board why Partner orders have a separate approval threshold. The cap applies only to approved discounts.
    let evaluatePromoPolicy (validated: ValidatedOrder) : PromoDecision =
        let order = orderData validated
        match validated |> salesChannel with
        | _ when (order.DiscountPct |> hasNegativeDiscount) ->
            Rejected "Negative discount"
        | (Direct | Retail) when (order.DiscountPct |> hasDiscountAbove 0.12m) ->
            NeedsReview (order.DiscountPct, "Exceeds 12% channel policy threshold")
        | Partner when (order.DiscountPct |> hasDiscountAbove 0.15m) ->
            NeedsReview (order.DiscountPct, "Exceeds 15% channel policy threshold")
        | Direct | Retail | Partner ->
            AutoApproved (settleNetTotal order.OrderTotal order.DiscountPct)

    let decide (input: OrderInput) : Result<PromoDecision, ValidationError> =
        input |> validateOrder |> Result.map evaluatePromoPolicy

    /// @board samples
    /// @board featured 4, 5, 6, 7, 10, 9
    let samples : (string * OrderInput) list =
        [ ("Normal Order (8%)", { Channel = "Direct"; DiscountPct = 0.08m; OrderTotal = 250m; Qty = 3 })
          ("Partner · 15% discount", { Channel = "Partner"; DiscountPct = 0.15m; OrderTotal = 600m; Qty = 5 })
          ("Invalid Qty (0)", { Channel = "Direct"; DiscountPct = 0.05m; OrderTotal = 120m; Qty = 0 })
          ("11.99% discount", { Channel = "Direct"; DiscountPct = 0.1199m; OrderTotal = 250m; Qty = 3 })
          ("12% discount", { Channel = "Direct"; DiscountPct = 0.12m; OrderTotal = 250m; Qty = 3 })
          ("12.01% discount", { Channel = "Direct"; DiscountPct = 0.1201m; OrderTotal = 250m; Qty = 3 })
          ("14% discount", { Channel = "Direct"; DiscountPct = 0.14m; OrderTotal = 250m; Qty = 3 })
          ("15.01% discount", { Channel = "Direct"; DiscountPct = 0.1501m; OrderTotal = 250m; Qty = 3 })
          ("14% discount, Qty 0", { Channel = "Direct"; DiscountPct = 0.14m; OrderTotal = 250m; Qty = 0 })
          ("Partner · 14% discount", { Channel = "Partner"; DiscountPct = 0.14m; OrderTotal = 250m; Qty = 3 })
          ("Partner · 15.01% discount", { Channel = "Partner"; DiscountPct = 0.1501m; OrderTotal = 250m; Qty = 3 })
          ("Retail · $100 discount cap", { Channel = "Retail"; DiscountPct = 0.12m; OrderTotal = 1000m; Qty = 1 })
          ("Web · Qty 500", { Channel = " web "; DiscountPct = 0.10m; OrderTotal = 250m; Qty = 500 })
          ("Direct · Qty 501", { Channel = "Direct"; DiscountPct = 0.10m; OrderTotal = 250m; Qty = 501 })
          ("Unknown channel", { Channel = "Wholesale"; DiscountPct = 0.10m; OrderTotal = 250m; Qty = 3 })
          ("Zero order total", { Channel = "Direct"; DiscountPct = 0.10m; OrderTotal = 0m; Qty = 3 })
          ("Negative discount", { Channel = "Direct"; DiscountPct = -0.01m; OrderTotal = 250m; Qty = 3 }) ]
