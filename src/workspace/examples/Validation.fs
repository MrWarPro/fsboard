module Validation

[<Measure>] type item

type Order = { Product: string; Quantity: int<item> }
type OrderError = MissingProduct | InvalidQuantity
type Decision = Accepted of product: string * quantity: int<item>

module private ValidationMechanics =
    let hasProduct (order: Order) = order.Product.Trim().Length > 0
    let hasValidQuantity (order: Order) = order.Quantity >= 1<item> && order.Quantity <= 500<item>

module OrderValidation =
    open ValidationMechanics

    /// @board why A product must be identified before checking whether the requested quantity can be accepted.
    let checkProduct (order: Order) : Result<Order, OrderError> =
        match order with
        | _ when order |> hasProduct -> Ok order
        | _ -> Error MissingProduct

    /// @board why Requests can contain 1 to 500 items.
    let checkQuantity (order: Order) : Result<Order, OrderError> =
        match order with
        | _ when order |> hasValidQuantity -> Ok order
        | _ -> Error InvalidQuantity

    /// @board why Once both checks pass, report the product and quantity accepted by this policy.
    let acceptOrder (order: Order) : Decision =
        Accepted (order.Product, order.Quantity)

    let decide (order: Order) : Result<Decision, OrderError> =
        order |> checkProduct |> Result.bind checkQuantity |> Result.map acceptOrder

    /// @board samples
    let samples : (string * Order) list =
        [ "Valid order", { Product = "Paper"; Quantity = 2<item> }
          "Missing product", { Product = ""; Quantity = 2<item> }
          "Quantity · 0", { Product = "Paper"; Quantity = 0<item> }
          "Missing product and quantity", { Product = ""; Quantity = 0<item> }
          "Quantity · 500", { Product = "Paper"; Quantity = 500<item> }
          "Quantity · 501", { Product = "Paper"; Quantity = 501<item> } ]
