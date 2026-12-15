import {
  createHook,
  createWorkflow,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { z } from "zod"
import {
  acquireLockStep,
  completeCartWorkflow,
  refreshCartItemsWorkflow,
  releaseLockStep,
  useQueryGraphStep,
} from "@medusajs/medusa/core-flows"
import { syncSubscriptionCartPricingStep } from "../workflows/steps/sync-subscription-cart-pricing"
import { activateSubscriptionIfAlreadyPaidStep } from "../workflows/steps/activate-subscription-if-already-paid"
import { createInitialRenewalCycleStep } from "../workflows/steps/create-initial-renewal-cycle"
import { labelSubscriptionOrderAdjustmentsStep } from "../workflows/steps/label-subscription-order-adjustments"
import {
  createSubscriptionRecordStep,
  type CreateSubscriptionRecordStepInput,
} from "../workflows/steps/create-subscription-record"
import { linkSubscriptionCommerceEntitiesStep } from "../workflows/steps/link-subscription-commerce-entities"
import {
  validateSubscriptionCartStep,
  type ValidateSubscriptionCartStepInput,
} from "../workflows/steps/validate-subscription-cart"
import { addCompleteAllowedMetadataEntryStep } from "./steps/add-complete-allowed-metadata-entry"
// `advanceCadence` lives in `common/utils` so that workflow steps can reuse it
// without importing this module (importing it composes this workflow).
import { advanceCadence } from "../common/utils/advance-cadence"
import { calculateFirstRenewal } from "../common/utils/first-renewal"
import { calculateMinimumEndAt } from "../modules/subscription/utils/planned-end"

export type CreateSubscriptionFromCartWorkflowInput =
  ValidateSubscriptionCartStepInput

export const subscriptionCreatedResult = z.void().optional()

export type SubscriptionCreatedHookInput = {
  subscription_id: string
  order_id: string
  cart_id: string
  customer_id: string
}

/**
 * Typed registration surface for the runtime-only `subscriptionCreated` hook
 * (see the note at its `createHook` call for why it is absent from the
 * workflow's hook types).
 */
export type SubscriptionCreatedHook = (
  invoke: (
    input: SubscriptionCreatedHookInput,
    context: { container: import("@medusajs/framework/types").MedusaContainer }
  ) => unknown,
  compensate?: (
    input: unknown,
    context: { container: import("@medusajs/framework/types").MedusaContainer }
  ) => unknown
) => void

export const createSubscriptionFromCartWorkflow = createWorkflow(
  "create-subscription-from-cart",
  function (input: CreateSubscriptionFromCartWorkflowInput) {
    acquireLockStep({
      key: input.cart_id,
      timeout: 30,
      ttl: 120,
    })

    const pricingSync = syncSubscriptionCartPricingStep({
      cart_id: input.cart_id,
    })

    const refreshedCart = refreshCartItemsWorkflow.runAsStep({
      input: transform({ pricingSync, input }, ({ input }) => ({
        cart_id: input.cart_id,
        force_refresh: true,
      })),
    })

    const validatedCart = validateSubscriptionCartStep(input)
    addCompleteAllowedMetadataEntryStep({ cartId: input.cart_id })

    const completedCart = completeCartWorkflow.runAsStep({
      input: transform({ refreshedCart, input }, ({ input }) => ({
        id: input.cart_id,
      })),

    })
    const orderId = transform({ completedCart }, ({ completedCart }) => {
      return completedCart.id
    })

    labelSubscriptionOrderAdjustmentsStep({
      order_id: orderId,
    })

    const orderQuery = useQueryGraphStep({
      entity: "order",
      fields: ["id", "display_id", "created_at", "subscription.id"],
      filters: {
        id: [orderId],
      },
      options: {
        isList: false,
      },
    }).config({
      name: "load-completed-subscription-order",
    })

    const existingSubscriptionId = transform({ orderQuery }, ({ orderQuery }) => orderQuery.data.subscription?.id)

    // If order isn't linked to subscription then we are running this workflow for the 1st time and we should create the subscription for it
    const createdSubscription = when("create-subscription", { existingSubscriptionId }, ({ existingSubscriptionId }) => !existingSubscriptionId).then(() => {
      const createSubscriptionInput = transform(
        { validatedCart, orderQuery, orderId },
        ({ validatedCart, orderQuery, orderId }) => {
          const order = orderQuery.data

          if (!order) {
            throw new Error(`Completed order '${orderId}' was not found`)
          }

          return buildSubscriptionInput(validatedCart, order)
        }
      )

      const createdSubscription = createSubscriptionRecordStep(createSubscriptionInput)

      linkSubscriptionCommerceEntitiesStep({
        subscription_id: createdSubscription.id,
        customer_id: validatedCart.customer_id,
        cart_id: validatedCart.cart_id,
        order_id: orderId,
      }).config({
        name: "create-subscription-commerce-links",
      })

      activateSubscriptionIfAlreadyPaidStep({
        subscription_id: createdSubscription.id,
        cart_id: validatedCart.cart_id,
      })

      createInitialRenewalCycleStep({
        subscription_id: createdSubscription.id,
      })

      // Declared inside the `when` branch so it fires only when a subscription
      // was genuinely created — never on the idempotent replay path for a cart
      // that already has one (core does the same with `completeCartWorkflow`'s
      // `orderCreated`). Handlers use it to react to the new subscription, e.g.
      // capturing discount terms from the initial order.
      //
      // Deliberately NOT referenced in the WorkflowResponse `hooks` array:
      // passing a branch-created hook handle there corrupts the composed flow
      // (the first composition loses the trailing release-lock chain, and the
      // divergent recomposition then fails WorkflowManager's duplicate check at
      // boot). Core keeps its own branch hooks (`orderCreated` on
      // `completeCartWorkflow`) out of the array for the same reason — the hook
      // still registers and fires; it is just invisible in the workflow's hook
      // types, so consumers cast (see `SubscriptionCreatedHookInput`).
      createHook(
        "subscriptionCreated",
        {
          subscription_id: createdSubscription.id,
          order_id: orderId,
          cart_id: validatedCart.cart_id,
          customer_id: validatedCart.customer_id,
        },
        {
          resultValidator: subscriptionCreatedResult,
        }
      )

      return createdSubscription
    })

    const subscriptionId = transform({ existingSubscriptionId, createdSubscription }, ({ existingSubscriptionId, createdSubscription }) => {
      const id = existingSubscriptionId ?? createdSubscription?.id
      if (id === undefined) {
        throw new Error("Subscription create flow did not resolve existing subscription neither created new")
      }
      return id
    })

    const subscriptionQuery = useQueryGraphStep({
      entity: "subscription",
      fields: [
        "id",
        "reference",
        "status",
        "customer_id",
        "cart_id",
        "product_id",
        "variant_id",
        "frequency_interval",
        "frequency_value",
        "started_at",
        "next_renewal_at",
        "last_renewal_at",
        "paused_at",
        "cancelled_at",
        "cancel_effective_at",
        "skip_next_cycle",
        "is_trial",
        "trial_ends_at",
        "customer_snapshot",
        "product_snapshot",
        "pricing_snapshot",
        "shipping_address",
        "source_snapshot",
        "payment_context",
        "pending_update_data",
        "metadata",
      ],
      filters: {
        id: [subscriptionId],
      },
      options: {
        isList: false,
      },
    }).config({
      name: "load-created-or-existing-subscription",
    })

    releaseLockStep({ key: input.cart_id })

    return new WorkflowResponse({
      type: "order" as const,
      order: orderQuery.data,
      subscription: subscriptionQuery.data,
    })
  }
)

export default createSubscriptionFromCartWorkflow

function toDate(value: string | Date) {
  return value instanceof Date ? value : new Date(value)
}

export function buildSubscriptionInput(
  validatedCart: {
    customer_id: string
    cart_id: string
    frequency_interval: CreateSubscriptionRecordStepInput["frequency_interval"]
    frequency_value: number
    customer_snapshot: CreateSubscriptionRecordStepInput["customer_snapshot"]
    product_snapshot: CreateSubscriptionRecordStepInput["product_snapshot"]
    pricing_snapshot: CreateSubscriptionRecordStepInput["pricing_snapshot"]
    source_snapshot: CreateSubscriptionRecordStepInput["source_snapshot"]
    shipping_address?: CreateSubscriptionRecordStepInput["shipping_address"]
    payment_context: CreateSubscriptionRecordStepInput["payment_context"]
    trial_days: number
    minimum_cycles: number | null
  },
  order: { id: string, display_id?: string | number | null, created_at: string | Date }
): CreateSubscriptionRecordStepInput {
  const startedAt = toDate(order.created_at)
  const { trial_ends_at: trialEndsAt, next_renewal_at: nextRenewalAt } =
    calculateFirstRenewal({
      started_at: startedAt,
      frequency_interval: validatedCart.frequency_interval,
      frequency_value: validatedCart.frequency_value,
      trial_days: validatedCart.trial_days,
    })

  if (!nextRenewalAt) {
    throw new Error("Subscription create flow failed to calculate next renewal date")
  }

  const minimumEndAt = calculateMinimumEndAt({
    started_at: startedAt,
    trial_days: validatedCart.trial_days,
    minimum_cycles: validatedCart.minimum_cycles,
    frequency_interval: validatedCart.frequency_interval,
    frequency_value: validatedCart.frequency_value,
  })

  return {
    customer_id: validatedCart.customer_id,
    cart_id: validatedCart.cart_id,
    order_id: order.id,
    order_display_id: order.display_id ?? null,
    started_at: startedAt.toISOString(),
    frequency_interval: validatedCart.frequency_interval,
    frequency_value: validatedCart.frequency_value,
    customer_snapshot: validatedCart.customer_snapshot,
    product_snapshot: validatedCart.product_snapshot,
    pricing_snapshot: validatedCart.pricing_snapshot,
    source_snapshot: validatedCart.source_snapshot,
    shipping_address: validatedCart.shipping_address,
    payment_context: validatedCart.payment_context,
    is_trial: validatedCart.trial_days > 0,
    trial_ends_at: trialEndsAt ? trialEndsAt.toISOString() : null,
    next_renewal_at: nextRenewalAt.toISOString(),
    minimum_end_at: minimumEndAt ? minimumEndAt.toISOString() : null,
  }
}

export { advanceCadence }
