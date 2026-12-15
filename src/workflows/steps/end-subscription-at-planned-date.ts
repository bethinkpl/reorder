import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import SubscriptionModuleService from "../../modules/subscription/service"
import { SubscriptionStatus } from "../../modules/subscription/types"
import { subscriptionErrors } from "../../modules/subscription/utils/errors"
import { findPlannedEndBlocker } from "../utils/planned-end-blocker"

export const PLANNED_END_CANCEL_REASON = "planned_end"

export type EndSubscriptionAtPlannedDateStepInput = {
  subscription_id: string
}

export type PlannedEndSubscriptionRecord = {
  id: string
  reference: string
  customer_id: string
  status: SubscriptionStatus
  planned_end_at: Date | null
  next_renewal_at: Date | null
  cancelled_at: Date | null
  cancel_effective_at: Date | null
  skip_next_cycle: boolean
  customer_snapshot: {
    full_name?: string | null
  } | null
  product_snapshot: {
    product_title?: string | null
    variant_title?: string | null
  } | null
  metadata: Record<string, unknown> | null
}

export type EndSubscriptionAtPlannedDateStepOutput = {
  current: PlannedEndSubscriptionRecord
  previous: PlannedEndSubscriptionRecord
}

type EndSubscriptionAtPlannedDateCompensation = Pick<
  PlannedEndSubscriptionRecord,
  | "id"
  | "status"
  | "next_renewal_at"
  | "cancelled_at"
  | "cancel_effective_at"
  | "skip_next_cycle"
  | "metadata"
>

export const endSubscriptionAtPlannedDateStep = createStep(
  "end-subscription-at-planned-date",
  async function (input: EndSubscriptionAtPlannedDateStepInput, { container }) {
    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    const subscription = (await subscriptionModuleService.retrieveSubscription(
      input.subscription_id
    )) as PlannedEndSubscriptionRecord

    const now = new Date()
    const blocker = await findPlannedEndBlocker(container, subscription, now)

    if (blocker) {
      throw subscriptionErrors.conflict(
        `Subscription '${subscription.id}' can't end at its planned date: ${blocker}`
      )
    }

    const nextRenewalAt = subscription.next_renewal_at
      ? new Date(subscription.next_renewal_at)
      : null
    const cancelEffectiveAt =
      nextRenewalAt && nextRenewalAt.getTime() > now.getTime()
        ? nextRenewalAt
        : now

    const updated = (await subscriptionModuleService.updateSubscriptions({
      id: subscription.id,
      status: SubscriptionStatus.CANCELLED,
      cancelled_at: now,
      cancel_effective_at: cancelEffectiveAt,
      next_renewal_at: null,
      skip_next_cycle: false,
      metadata: {
        ...(subscription.metadata ?? {}),
        cancel_context: {
          reason: PLANNED_END_CANCEL_REASON,
          effective_at: PLANNED_END_CANCEL_REASON,
          cancelled_at: now.toISOString(),
          triggered_by: null,
        },
      },
    })) as PlannedEndSubscriptionRecord

    return new StepResponse<
      EndSubscriptionAtPlannedDateStepOutput,
      EndSubscriptionAtPlannedDateCompensation
    >(
      {
        current: updated,
        previous: subscription,
      },
      {
        id: subscription.id,
        status: subscription.status,
        next_renewal_at: subscription.next_renewal_at,
        cancelled_at: subscription.cancelled_at,
        cancel_effective_at: subscription.cancel_effective_at,
        skip_next_cycle: subscription.skip_next_cycle,
        metadata: subscription.metadata,
      }
    )
  },
  async function (compensation, { container }) {
    if (!compensation) {
      return
    }

    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    await subscriptionModuleService.updateSubscriptions(compensation)
  }
)
