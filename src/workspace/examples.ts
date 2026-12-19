import type { Workspace } from './model';
import { generatePromoFSharp } from '../playground/promoFSharp';
import partialRefundSource from './examples/PartialRefund.fs?raw';
import reviewSource from './examples/Review.fs?raw';
import validationSource from './examples/Validation.fs?raw';
import saasPlanChangeSource from './examples/SaasPlanChange.fs?raw';
import pullRequestTriageSource from './examples/PullRequestTriage.fs?raw';

export interface EditGuide {
  file: string;
  find: string;
  instruction: string;
  experiment?: { question: string; scenario: string; replacement: string };
}

export interface Example {
  id: string; label: string; description: string;
  workspace: Workspace; tryIt: EditGuide;
}

export const EXAMPLES: Example[] = [
  {
    id: 'advent-promo-policy', label: 'Order Promo Policy', description: 'Follow order validation and discount thresholds through a Result railway.',
    workspace: {
      version: 1, title: 'Order Promo Policy', question: 'Which checks and discount limits route an order?',
      notes: 'The preset starts at 12% for Direct and Retail and 15% for Partner. Validation creates a private ValidatedOrder before evaluation.',
      entryPoint: 'Promo.OrderPromoPolicy.decide', files: [{ name: 'Promo.fs', content: generatePromoFSharp().code }],
    },
    tryIt: { file: 'Promo.fs', find: 'let validateOrder', instruction: 'Follow validateOrder into evaluatePromoPolicy. The private ValidatedOrder marks where channel, quantity and total have been checked.' },
  },
  {
    id: 'review', label: 'Order Credit Review',
    description: 'See how credit and a discount above 12% affect an order.',
    workspace: {
      version: 1, title: 'Order Credit Review', question: 'When does an order need Finance review?',
      notes: 'The policy takes credit and discount as inputs. It stops blocked orders regardless of their discount.',
      entryPoint: 'Review.OrderReview.decide', files: [{ name: 'Review.fs', content: reviewSource }],
    },
    tryIt: { file: 'Review.fs', find: '| Clear -> Ready', instruction: 'Compare Clear at 12% and 12.01%, then run the Blocked case. Remove the final Clear branch in Review.fs to inspect the FS0025 incomplete-match warning directly on the stage card before restoring it.' },
  },
  {
    id: 'validation', label: 'Validation Railway',
    description: 'See which of two checks stops an order before acceptance.',
    workspace: {
      version: 1, title: 'Validation Railway', question: 'Which check stops an order before it can be accepted?',
      notes: 'The policy checks the product before quantity. A failed check passes its Error past any remaining stages.',
      entryPoint: 'Validation.OrderValidation.decide', files: [{ name: 'Validation.fs', content: validationSource }],
    },
    tryIt: { file: 'Validation.fs', find: 'Result.bind checkQuantity', instruction: 'Run Missing product and Quantity · 0. Compare the stage each error comes from and which stages are bypassed.' },
  },
  {
    id: 'saas-plan-change', label: 'SaaS Plan Change (3-Way Router)',
    description: 'Route upgrades, cycle-end downgrades, and annual cancellations onto parallel policy tracks.',
    workspace: {
      version: 1, title: 'SaaS Plan Change', question: 'How does a subscription change route between upgrade billing, downgrade seat caps, and cancellation fees?',
      notes: 'Triage routes valid requests to applyUpgrade, scheduleDowngrade, or handleCancellation. Invalid requests go directly to RejectedChange.',
      entryPoint: 'SaasPlanChangePolicy.decide', files: [{ name: 'SaasPlanChange.fs', content: saasPlanChangeSource }],
    },
    tryIt: { file: 'SaasPlanChange.fs', find: 'match input |> triage with', instruction: 'Switch between Upgrade, Downgrade, Annual cancellation, and Invalid seat count to watch the 3-way DU router light up each parallel track or bypass straight to RejectedChange.' },
  },
  {
    id: 'pr-release-gate', label: 'PR & Release Gate (3-Way Router)',
    description: 'Triage hotfixes, DB migrations, and standard PRs across release freezes and approval caps.',
    workspace: {
      version: 1, title: 'PR & Release Gate', question: 'How does a pull request route across hotfix, DB migration, standard merge, and release-freeze rules?',
      notes: 'Multi-Way DU Router with two direct short-circuit exits (Frozen and Invalid) alongside three parallel branch tracks: evaluateHotfix, evaluateMigration, and evaluateStandard.',
      entryPoint: 'PullRequestTriagePolicy.decide', files: [{ name: 'PullRequestTriage.fs', content: pullRequestTriageSource }],
    },
    tryIt: { file: 'PullRequestTriage.fs', find: 'match input |> triage with', instruction: 'Compare a 100-line vs 101-line PR, a hotfix migration during freeze, a frozen non-hotfix PR, and a failing CI check to watch both parallel tracks and direct overpass exits.' },
  },
  {
    id: 'partial-refund', label: 'Partial Refund', description: 'Compare the refund limit and a pending chargeback on the same payment.',
    workspace: {
      version: 1, title: 'Partial Refund', question: 'With $70 left to refund, what happens when a chargeback is pending?',
      notes: 'The customer paid $100 and already received $30 back. This policy checks the remaining balance before checking for a dispute.',
      entryPoint: 'PartialRefund.decide', files: [{ name: 'PartialRefund.fs', content: partialRefundSource }],
    },
    tryIt: {
      file: 'PartialRefund.fs',
      find: '    |> checkRefundLimit\n    |> Result.bind checkDispute',
      instruction: 'The customer paid $100 and got $30 back. With $75 requested and a chargeback pending, which check stops the refund?',
      experiment: {
        question: 'What if we check the dispute first?',
        scenario: '$75 · Pending',
        replacement: '    |> checkDispute\n    |> Result.bind checkRefundLimit',
      },
    },
  },
];

const BLANK_POLICY_SOURCE = `module Policy

type Request = { Amount: decimal; ApprovedByManager: bool }
type Decision = AutoApproved | NeedsApproval | Rejected of string

/// @board why Keep low-value requests fast while requiring sign-off above the threshold.
let evaluate (input: Request) : Decision =
    match input.Amount with
    | amount when amount <= 0m -> Rejected "Amount must be positive"
    | amount when amount > 500m && not input.ApprovedByManager -> NeedsApproval
    | _ -> AutoApproved

let decide (input: Request) : Decision =
    input |> evaluate

/// @board samples
let samples : (string * Request) list =
    [ ("Small request ($120)", { Amount = 120m; ApprovedByManager = false })
      ("Over $500 without manager", { Amount = 750m; ApprovedByManager = false })
      ("Over $500 with manager", { Amount = 750m; ApprovedByManager = true })
      ("Invalid amount ($0)", { Amount = 0m; ApprovedByManager = false }) ]
`;

const BLANK_POLICY_WORKSPACE: Workspace = {
  version: 1,
  title: 'Custom Policy',
  question: 'When should a request be approved, held, or rejected?',
  notes: 'Minimal ROP-CONTRACT-v1 starter policy.',
  entryPoint: 'Policy.decide',
  files: [{ name: 'Policy.fs', content: BLANK_POLICY_SOURCE }],
};

export function createBlankPolicyWorkspace(): Workspace {
  return structuredClone(BLANK_POLICY_WORKSPACE);
}

export function freshExample(id: string): Workspace {
  return structuredClone(EXAMPLES.find(e => e.id === id)?.workspace ?? EXAMPLES[0].workspace);
}
