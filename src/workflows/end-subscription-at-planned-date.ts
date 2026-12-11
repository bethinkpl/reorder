import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { acquireLockStep, releaseLockStep } from "@medusajs/medusa/core-flows"
import { renewalSubscriptionLockKey } from "../modules/renewal/utils/lock-key"
import { normalizeActivityLogEvent } from "../modules/activity-log/utils/normalize-log-event"
import {
  ActivityLogActorType,
  ActivityLogEventType,
} from "../modules/activity-log/types"
import { createSubscriptionLogEventStep } from "./steps/create-subscription-log-event"
import { ensureNextRenewalCycleStep } from "./steps/ensure-next-renewal-cycle"
import {
  endSubscriptionAtPlannedDateStep,
  type EndSubscriptionAtPlannedDateStepInput,
  PLANNED_END_CANCEL_REASON,
} from "./steps/end-subscription-at-planned-date"
import { toISOStringOrNull } from "./utils/date-output"

export type EndSubscriptionAtPlannedDateWorkflowInput =
  EndSubscriptionAtPlannedDateStepInput

export const endSubscriptionAtPlannedDateWorkflow = createWorkflow(
  "end-subscription-at-planned-date",
  function (input: EndSubscriptionAtPlannedDateWorkflowInput) {
    const renewalLockKey = transform({ input }, function ({ input }) {
      return renewalSubscriptionLockKey(input.subscription_id)
    })

    acquireLockStep({
      key: renewalLockKey,
      timeout: 5,
      ttl: 120,
      executeOnSubWorkflow: true,
    }).config({
      name: "acquire-end-subscription-at-planned-date-renewal-lock",
    })

    const change = endSubscriptionAtPlannedDateStep(input)

    const logInput = transform({ change }, function ({ change }) {
      const { current, previous } = change

      return {
        log_event: normalizeActivityLogEvent({
          subscription_id: current.id,
          customer_id: current.customer_id,
          event_type: ActivityLogEventType.SUBSCRIPTION_ENDED,
          actor_type: ActivityLogActorType.SCHEDULER,
          actor_id: null,
          display: {
            subscription_reference: current.reference,
            customer_name: current.customer_snapshot?.full_name ?? null,
            product_title: current.product_snapshot?.product_title ?? null,
            variant_title: current.product_snapshot?.variant_title ?? null,
          },
          previous_state: {
            status: previous.status,
            next_renewal_at: toISOStringOrNull(previous.next_renewal_at),
          },
          new_state: {
            status: current.status,
            cancelled_at: toISOStringOrNull(current.cancelled_at),
            cancel_effective_at: toISOStringOrNull(current.cancel_effective_at),
            next_renewal_at: toISOStringOrNull(current.next_renewal_at),
          },
          reason: PLANNED_END_CANCEL_REASON,
          metadata: {
            planned_end_at: toISOStringOrNull(current.planned_end_at),
          },
          dedupe: {
            scope: "subscription",
            target_id: current.id,
            qualifier: toISOStringOrNull(current.planned_end_at),
          },
        }),
      }
    })
    createSubscriptionLogEventStep(logInput)

    const ensureInput = transform({ change }, function ({ change }) {
      return {
        subscription_id: change.current.id,
      }
    })
    const renewal_cycle = ensureNextRenewalCycleStep(ensureInput)

    releaseLockStep({
      key: renewalLockKey,
      executeOnSubWorkflow: true,
    }).config({
      name: "release-end-subscription-at-planned-date-renewal-lock",
    })

    return new WorkflowResponse({
      subscription: change.current,
      renewal_cycle,
    })
  }
)

export default endSubscriptionAtPlannedDateWorkflow
