import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import SubscriptionModuleService from "../../modules/subscription/service"
import { SubscriptionStatus } from "../../modules/subscription/types"
import { subscriptionErrors } from "../../modules/subscription/utils/errors"
import {
  assertPlannedEndAtAcceptable,
  assertPlannedEndAtNotBeforeMinimum,
  PLANNED_END_SCHEDULABLE_STATUSES,
} from "../../modules/subscription/utils/planned-end"

export type ScheduleSubscriptionEndSource = "admin" | "store"

export type ScheduleSubscriptionEndStepInput = {
  id: string
  planned_end_at: string | null
  reason?: string
  triggered_by?: string | null
  source: ScheduleSubscriptionEndSource
}

export type ScheduledEndSubscriptionRecord = {
  id: string
  reference: string
  customer_id: string
  status: SubscriptionStatus
  planned_end_at: Date | null
  minimum_end_at: Date | null
  updated_at: Date
  customer_snapshot: {
    full_name?: string | null
  } | null
  product_snapshot: {
    product_title?: string | null
    variant_title?: string | null
  } | null
}

export type ScheduleSubscriptionEndStepOutput = {
  changed: boolean
  current: ScheduledEndSubscriptionRecord
  previous: ScheduledEndSubscriptionRecord
}

type ScheduleSubscriptionEndCompensation = {
  changed: boolean
  id: string
  planned_end_at: Date | null
}

function toTimeOrNull(value: Date | string | null) {
  return value ? new Date(value).getTime() : null
}

export const scheduleSubscriptionEndStep = createStep(
  "schedule-subscription-end",
  async function (input: ScheduleSubscriptionEndStepInput, { container }) {
    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    const subscription = (await subscriptionModuleService.retrieveSubscription(
      input.id
    )) as ScheduledEndSubscriptionRecord

    if (!PLANNED_END_SCHEDULABLE_STATUSES.includes(subscription.status)) {
      throw subscriptionErrors.invalidState(
        input.id,
        "schedule an end",
        subscription.status
      )
    }

    const plannedEndAt = input.planned_end_at
      ? new Date(input.planned_end_at)
      : null

    if (
      toTimeOrNull(subscription.planned_end_at) === toTimeOrNull(plannedEndAt)
    ) {
      return new StepResponse<
        ScheduleSubscriptionEndStepOutput,
        ScheduleSubscriptionEndCompensation
      >(
        {
          changed: false,
          current: subscription,
          previous: subscription,
        },
        {
          changed: false,
          id: subscription.id,
          planned_end_at: subscription.planned_end_at,
        }
      )
    }

    if (plannedEndAt) {
      assertPlannedEndAtAcceptable(plannedEndAt, new Date())

      if (input.source === "store") {
        assertPlannedEndAtNotBeforeMinimum(
          plannedEndAt,
          subscription.minimum_end_at
        )
      }
    }

    const updated = (await subscriptionModuleService.updateSubscriptions({
      id: input.id,
      planned_end_at: plannedEndAt,
    })) as ScheduledEndSubscriptionRecord

    return new StepResponse<
      ScheduleSubscriptionEndStepOutput,
      ScheduleSubscriptionEndCompensation
    >(
      {
        changed: true,
        current: updated,
        previous: subscription,
      },
      {
        changed: true,
        id: subscription.id,
        planned_end_at: subscription.planned_end_at,
      }
    )
  },
  async function (
    compensation: ScheduleSubscriptionEndCompensation | undefined,
    { container }
  ) {
    if (!compensation?.changed) {
      return
    }

    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    await subscriptionModuleService.updateSubscriptions({
      id: compensation.id,
      planned_end_at: compensation.planned_end_at,
    })
  }
)
