module Review

type Credit = Clear | Blocked
type Order = { Discount: decimal; Credit: Credit }
type Decision = Hold | FinanceReview | Ready

module private ReviewMechanics =
    let exceedsDiscountLimit limit (order: Order) = order.Discount > limit

module OrderReview =
    open ReviewMechanics

    /// @board why Blocked credit stops the order. Clear credit needs Finance review only above 12%.
    let decide (order: Order) : Decision =
        match order.Credit with
        | Blocked -> Hold
        | Clear when (order |> exceedsDiscountLimit 0.12m) -> FinanceReview
        | Clear -> Ready

    /// @board samples
    let samples : (string * Order) list =
        [ "Clear · 11.99%", { Credit = Clear; Discount = 0.1199m }
          "Clear · 12%", { Credit = Clear; Discount = 0.12m }
          "Clear · 12.01%", { Credit = Clear; Discount = 0.1201m }
          "Blocked · 12.01%", { Credit = Blocked; Discount = 0.1201m } ]
