import type { Example } from '../../src/workspace/examples';

const pricingFiles = [
  { name: 'Types.fs', content: `module Domain

[<Measure>]
type usd

type Order = { Product: string; Quantity: int; UnitPrice: decimal<usd> }
type Rates = { Discount: decimal }
type Quote = { Product: string; Total: decimal<usd> }
` },
  { name: 'Pricing.fs', content: `module Pricing
open Domain

// Each step has one responsibility and an explicit contract.
let normalize (order: Order) : Order =
    { order with Quantity = max 1 order.Quantity }

let price (rates: Rates) (order: Order) : Quote =
    { Product = order.Product
      Total = decimal order.Quantity * order.UnitPrice * (1M - rates.Discount) }

let summarize (quote: Quote) : string =
    sprintf "%s: %A" quote.Product quote.Total
` },
  { name: 'Workflow.fs', content: `module Workflow
open Domain
open Pricing

let rates : Rates = { Discount = 0.10M }

// This defines a reusable function. It does not run a quote.
let quoteOrder = normalize >> price rates >> summarize

// This applies that function to an order.
let describeOrder (order: Order) : string =
    order |> quoteOrder
` },
];

export const LEGACY_EXAMPLES: Example[] = [
  {
    id: 'pricing', label: 'Pricing & quotes', description: 'Follow a reusable composition across three files.',
    workspace: { version: 1, title: 'From an order to a quote', question: 'How does an order become a priced summary?', notes: 'A selected domain model. Prices and discounts are supplied as values; database and payment integrations sit outside this view. The board shows structure, not executed totals.', entryPoint: 'Workflow.quoteOrder', files: pricingFiles },
    tryIt: { file: 'Workflow.fs', find: 'normalize >> price rates >> summarize', instruction: 'Remove “>> summarize”. The composition now returns a Quote; describeOrder still promises a string. Find the compiler error, then restore the stage.' },
  },
  {
    id: 'review', label: 'Order review', description: 'Read decisions and guarded branches in business terms.',
    workspace: { version: 1, title: 'Which orders need a review?', question: 'When is an order ready, and when does Finance need to review it?', notes: 'Credit facts are provided by an outer adapter. This model decides the outcome; it does not contact Finance or send notifications.', entryPoint: 'Review.decide', files: [
      { name: 'Types.fs', content: `module Domain

type Credit = Clear | Blocked
type Order = { Discount: decimal; Credit: Credit }
type Decision = Ready | FinanceReview | Hold
` },
      { name: 'Review.fs', content: `module Review
open Domain

let decide (order: Order) : Decision =
    match order.Credit with
    | Blocked -> Hold
    | Clear when order.Discount > 0.12M -> FinanceReview
    | Clear -> Ready
` },
    ] },
    tryIt: { file: 'Review.fs', find: '| Clear -> Ready', instruction: 'Remove the final Clear branch. A guarded Clear case does not cover every Clear order. Inspect the compiler warning, then restore the branch.' },
  },
  {
    id: 'channel-discounts', label: 'Discount approval by channel', description: 'Compare a shared discount limit with a threshold passed at the call site.',
    workspace: { version: 1, title: 'Discount approval by channel', question: 'Why can the same discount need review for one channel and be approved for another?', notes: 'Direct and retail orders share a 12% limit fixed in exceedsStandardDiscount. Partner orders pass their 8% limit directly to hasDiscountAbove. This board shows the policy from F# source.', entryPoint: 'Approval.decide', files: [
      { name: 'DiscountPolicy.fs', content: `module DiscountPolicy

type Channel = Direct | Retail | Partner
type Order = { Channel: Channel; Discount: decimal }
type Decision = Ready | FinanceReview

let hasDiscountAbove (threshold: decimal) (order: Order) : bool =
    order.Discount > threshold

let exceedsStandardDiscount : Order -> bool =
    hasDiscountAbove 0.12M
` },
      { name: 'Approval.fs', content: `module Approval
open DiscountPolicy

let decide (order: Order) : Decision =
    match order.Channel with
    | (Direct | Retail) when (order |> exceedsStandardDiscount) -> FinanceReview
    | Partner when (order |> hasDiscountAbove 0.08M) -> FinanceReview
    | Direct | Retail | Partner -> Ready
` },
    ] },
    tryIt: { file: 'DiscountPolicy.fs', find: '0.12M', instruction: 'Open exceedsStandardDiscount on the board to see where Direct and Retail share 0.12M. Compare it with Partner, where 0.08M stays visible in the guard.' },
  },
  {
    id: 'validation', label: 'Validation railway', description: 'Distinguish Result flow from an ordinary function chain.',
    workspace: { version: 1, title: 'Validate an order', question: 'Which checks can stop an order before acceptance?', notes: 'Validation returns explicit domain errors. No order is saved or executed here. The Result path propagates an existing Error through bind/map.', entryPoint: 'Validation.acceptOrder', files: [
      { name: 'Types.fs', content: `module Domain

type Order = { Product: string; Quantity: int }
type OrderError = MissingProduct | InvalidQuantity
` },
      { name: 'Validation.fs', content: `module Validation
open Domain

let checkProduct (order: Order) : Result<Order, OrderError> =
    if order.Product = "" then Error MissingProduct else Ok order

let checkQuantity (order: Order) : Result<Order, OrderError> =
    if order.Quantity < 1 then Error InvalidQuantity else Ok order

let acceptOrder (order: Order) : Result<string, OrderError> =
    order
    |> checkProduct
    |> Result.bind checkQuantity
    |> Result.map (fun valid -> valid.Product)
` },
    ] },
    tryIt: { file: 'Validation.fs', find: 'Result.bind checkQuantity', instruction: 'Change Result.bind to Result.map. Notice how a nested Result changes the next stage’s input. Read the compiler feedback, then undo the change.' },
  },
  {
    id: 'guided', label: 'Repair a missing file', description: 'Start with an incomplete domain and add its missing context.',
    workspace: { version: 1, title: 'Bring the missing pricing context', question: 'What does this workflow need before its stages can be resolved?', notes: 'Learning example: Pricing.fs was deliberately left out. Add the missing file to restore references. Missing context does not mean the workflow is impure.', entryPoint: 'Workflow.quoteOrder', files: [pricingFiles[0], pricingFiles[2]] },
    tryIt: { file: 'Workflow.fs', find: 'open Pricing', instruction: 'Pricing.fs is missing. Use “Add missing example file” to place it before Workflow.fs, then inspect the resolved composition.' },
  },
  {
    id: 'patterns', label: 'Active pattern triage', description: 'Follow classifier case references across files.',
    workspace: { version: 1, title: 'Which orders need a closer look?', question: 'Where are the HighValue and Routine classifications used?',
      notes: 'Classifiers and matches are shown as static source structure. Case edges identify pattern references; no order is evaluated. Partial Positive can leave values unmatched. The adapter example remains raw source.',
      entryPoint: 'Review.assess', files: [
        { name: 'Patterns.fs', content: `module Patterns

let (|HighValue|Routine|) amount =
    if amount >= 1000m then HighValue else Routine

let (|Positive|_|) quantity =
    if quantity > 0 then Some quantity else None
` },
        { name: 'Review.fs', content: `module Review
open Patterns

let assess amount =
    match amount with
    | HighValue -> "Review"
    | Routine -> "Ready"

let quantityLabel quantity =
    match quantity with
    | Positive value -> string value
    | _ -> "Invalid quantity"

let adapterBoundary value =
    let mutable observed = value
    observed <- observed + 1
    observed
` },
      ] },
    tryIt: { file: 'Review.fs', find: '| Routine -> "Ready"', instruction: 'Inspect the case links to the classifier in Patterns.fs. Remove Routine and read the compiler coverage warning; restore it before sharing.' },
  },
  {
    id: 'pockets', label: 'Match arm pockets', description: 'Read small branches inline and follow larger named rules.',
    workspace: { version: 1, title: 'Discount rules without losing the branches', question: 'Which rule does each customer tier select?', notes: 'Illustrates source-order pipelines, composition, argument slots, one nested match and a longer branch preserved in source. No prices are computed here.', entryPoint: 'Discounts.discount', files: [{ name: 'Discounts.fs', content: `module Discounts
type Tier = Guest | Member | Wholesale | Vip of bool | Enterprise
let baseDiscount amount = amount * 0.05m
let roundMoney amount = System.Decimal.Round(amount, 2)
let addBonus bonus amount = amount + bonus
let cap amount = min 100m amount
let quoteEnterprise amount = amount |> baseDiscount |> addBonus 3m |> roundMoney |> cap
let composed = baseDiscount >> addBonus 2m >> roundMoney
let discount tier amount =
    match tier with
    | Guest -> 0m
    | Member -> amount |> baseDiscount |> roundMoney
    | Wholesale -> addBonus 5m amount
    | Vip priority -> match priority with | true -> 20m | false -> 10m
    | Enterprise -> quoteEnterprise amount
` }] },
    tryIt: { file: 'Discounts.fs', find: '| Enterprise -> quoteEnterprise amount', instruction: 'Open the Enterprise rule to inspect its longer pipeline. Compare it with the inline Member pipeline and the nested Vip decision.' },
  },
  {
    id: 'eshop-lifecycle', label: 'eShop · Order Lifecycle', description: 'Read the five stages from checkout to shipment or cancellation.',
    workspace: {
      version: 1, title: 'eShop order lifecycle', question: 'Why can a cancelled order have no cancellation event?',
      notes: 'Static F# model of dotnet/eShop at 913acea.',
      entryPoint: 'OrderLifecycle.submitOrder',
      entryPoints: ['OrderLifecycle.submitOrder', 'OrderLifecycle.confirmGracePeriod', 'OrderLifecycle.verifyCatalogStock', 'OrderLifecycle.settlePaymentAndDeductStock', 'OrderLifecycle.shipOrCancelOrder'],
      files: [
        { name: 'OrderTypes.fs', content: `module OrderTypes

type OrderStatus = Submitted | AwaitingValidation | StockConfirmed | Paid | Shipped | Cancelled
type BasketLine = { ProductId: int; Units: int; Discount: decimal }
type OrderLine = { ProductId: int; Units: int; UnitPrice: decimal; Discount: decimal }
type Checkout = { BuyerId: string; RequestId: System.Guid; DetailsAccepted: bool; Lines: BasketLine list }
type StockLine = { ProductId: int; Units: int }

/// @board message
type GracePeriodMessage = GracePeriodConfirmedIntegrationEvent of orderId: int
type StockReply =
    | OrderStockConfirmedIntegrationEvent of orderId: int
    | OrderStockRejectedIntegrationEvent of orderId: int * shortProductIds: int list
type PaymentReply = OrderPaymentSucceededIntegrationEvent | OrderPaymentFailedIntegrationEvent
type FulfilmentCommand = ShipOrder | CancelOrder
type OrderError = EmptyBasket | InvalidCheckoutDetails | CannotShipFrom of OrderStatus | CannotCancelFrom of OrderStatus

/// @board message
type OrderNotice =
    | OrderStartedIntegrationEvent of buyerId: string
    | OrderStatusChangedToSubmittedIntegrationEvent of orderId: int
    | OrderStatusChangedToAwaitingValidationIntegrationEvent of orderId: int * lines: StockLine list
    | OrderStatusChangedToStockConfirmedIntegrationEvent of orderId: int
    | OrderStatusChangedToPaidIntegrationEvent of orderId: int * lines: StockLine list
    | OrderStatusChangedToShippedIntegrationEvent of orderId: int
    | OrderStatusChangedToCancelledIntegrationEvent of orderId: int

/// @board outcome
type OrderOutcome<'State> =
    | Applied of 'State * OrderNotice list
    | Ignored
    | Rejected of OrderError
` },
        { name: 'OrderLifecycle.fs', content: `module OrderLifecycle
open OrderTypes

let priceLine (prices: Map<int, decimal>) (line: BasketLine) : OrderLine =
    { ProductId = line.ProductId; Units = line.Units
      UnitPrice = prices[line.ProductId]; Discount = line.Discount }

let mergeLineGroup (productId: int, lines: OrderLine list) : OrderLine =
    let units = lines |> List.fold (fun total line -> total + line.Units) 0
    { ProductId = productId
      Units = units
      UnitPrice = (List.head lines).UnitPrice
      Discount = (lines |> List.maxBy (fun line -> line.Discount)).Discount }

/// @board note Collection pipeline for the checkout snapshot supplied by the host.
let prepareOrderLines (prices: Map<int, decimal>) (lines: BasketLine list) : OrderLine list =
    lines |> List.map (priceLine prices) |> List.groupBy (fun line -> line.ProductId) |> List.map mergeLineGroup

/// @board title Place the order
/// @board why Accept a submitted basket only when it has lines and valid checkout details.
let submitOrder (checkout: Checkout) (prices: Map<int, decimal>) (orderId: int) : OrderOutcome<OrderStatus * OrderLine list> =
    match checkout.Lines with
    | [] -> Rejected EmptyBasket
    | _ when not checkout.DetailsAccepted -> Rejected InvalidCheckoutDetails
    | lines ->
        let merged = prepareOrderLines prices lines
        Applied ((Submitted, merged), [OrderStartedIntegrationEvent checkout.BuyerId; OrderStatusChangedToSubmittedIntegrationEvent orderId])

/// @board title Wait for the grace period
/// @board why Move a submitted order to stock validation when the host confirms the grace period ended.
let confirmGracePeriod (trigger: GracePeriodMessage) (status: OrderStatus) (items: StockLine list) : OrderOutcome<OrderStatus> =
    match trigger, status with
    | GracePeriodConfirmedIntegrationEvent orderId, Submitted ->
        Applied (AwaitingValidation, [OrderStatusChangedToAwaitingValidationIntegrationEvent (orderId, items)])
    | _ -> Ignored

let shortProduct (available: Map<int, int>) (line: StockLine) : int option =
    match Map.tryFind line.ProductId available with
    | Some units when units < line.Units -> Some line.ProductId
    | _ -> None

let checkCatalog (available: Map<int, int>) (orderId: int) (items: StockLine list) : StockReply =
    match items |> List.choose (shortProduct available) with
    | [] -> OrderStockConfirmedIntegrationEvent orderId
    | shortages -> OrderStockRejectedIntegrationEvent (orderId, shortages)

/// @board title Check warehouse stock
/// @board why Use the host stock reply to confirm the order or cancel it for shortages.
let verifyCatalogStock (trigger: OrderNotice) (available: Map<int, int>) (status: OrderStatus) : OrderOutcome<OrderStatus> =
    match trigger with
    | OrderStatusChangedToAwaitingValidationIntegrationEvent (orderId, items) ->
        match checkCatalog available orderId items, status with
        | OrderStockRejectedIntegrationEvent _, AwaitingValidation -> Applied (Cancelled, [])
        | OrderStockConfirmedIntegrationEvent id, AwaitingValidation ->
            Applied (StockConfirmed, [OrderStatusChangedToStockConfirmedIntegrationEvent id])
        | _ -> Ignored
    | _ -> Ignored

/// @board title Settle payment, then deduct stock
/// @board why A successful payment makes the order eligible for fulfillment and requests stock deduction.
let settlePaymentAndDeductStock (trigger: OrderNotice) (reply: PaymentReply) (status: OrderStatus) (items: StockLine list) : OrderOutcome<OrderStatus> =
    match trigger, reply, status with
    | OrderStatusChangedToStockConfirmedIntegrationEvent id, OrderPaymentSucceededIntegrationEvent, StockConfirmed ->
        Applied (Paid, [OrderStatusChangedToPaidIntegrationEvent (id, items)])
    | OrderStatusChangedToStockConfirmedIntegrationEvent _, OrderPaymentFailedIntegrationEvent, (Paid | Shipped) ->
        Rejected (CannotCancelFrom status)
    | OrderStatusChangedToStockConfirmedIntegrationEvent id, OrderPaymentFailedIntegrationEvent, _ ->
        Applied (Cancelled, [OrderStatusChangedToCancelledIntegrationEvent id])
    | _ -> Ignored

let catalogDeductionRequest (trigger: OrderNotice) : StockLine list option =
    match trigger with
    | OrderStatusChangedToPaidIntegrationEvent (_, items) -> Some items
    | _ -> None

/// @board title Ship or cancel the order
/// @board why Allow shipping only after payment and restrict when cancellation is possible.
let shipOrCancelOrder (command: FulfilmentCommand) (status: OrderStatus) (orderId: int) : OrderOutcome<OrderStatus> =
    match command, status with
    | ShipOrder, Paid -> Applied (Shipped, [OrderStatusChangedToShippedIntegrationEvent orderId])
    | ShipOrder, _ -> Rejected (CannotShipFrom status)
    | CancelOrder, (Paid | Shipped) -> Rejected (CannotCancelFrom status)
    | CancelOrder, _ -> Applied (Cancelled, [OrderStatusChangedToCancelledIntegrationEvent orderId])
` },
      ],
    },
    tryIt: { file: 'OrderLifecycle.fs', find: '| ShipOrder, _ -> Rejected (CannotShipFrom status)', instruction: 'Remove the fallback.' },
  },
];

export function legacyWorkspace(id: string) {
  return structuredClone(LEGACY_EXAMPLES.find(example => example.id === id)!.workspace);
}
