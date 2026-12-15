import {
  createWorkflow,
  transform,
  when,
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
  scheduleSubscriptionEndStep,
  type ScheduleSubscriptionEndStepInput,
} from "./steps/schedule-subscription-end"
import { assertNoChargeInFlightStep } from "./utils/assert-no-charge-in-flight"
import { toISOStringOrNull } from "./utils/date-output"

export type ScheduleSubscriptionEndWorkflowInput = ScheduleSubscriptionEndStepInput

export const scheduleSubscriptionEndWorkflow = createWorkflow(
  "schedule-subscription-end",
  function (input: ScheduleSubscriptionEndWorkflowInput) {
    const renewalLockKey = transform({ input }, function ({ input }) {
      return renewalSubscriptionLockKey(input.id)
    })

    acquireLockStep({
      key: renewalLockKey,
      timeout: 5,
      ttl: 120,
      executeOnSubWorkflow: true,
    }).config({
      name: "acquire-schedule-subscription-end-renewal-lock",
    })

    const chargeInFlightInput = transform({ input }, function ({ input }) {
      return {
        subscription_id: input.id,
      }
    })
    assertNoChargeInFlightStep(chargeInFlightInput)

    const change = scheduleSubscriptionEndStep(input)

    when(
      "log-subscription-end-change",
      { change },
      function ({ change }) {
        return change.changed
      }
    ).then(function () {
      const logInput = transform(
        { change, input },
        function ({ change, input }) {
          const { current, previous } = change

          return {
            log_event: normalizeActivityLogEvent({
              subscription_id: current.id,
              customer_id: current.customer_id,
              event_type: current.planned_end_at
                ? ActivityLogEventType.SUBSCRIPTION_END_SCHEDULED
                : ActivityLogEventType.SUBSCRIPTION_END_CLEARED,
              actor_type: ActivityLogActorType.USER,
              actor_id: input.triggered_by ?? null,
              display: {
                subscription_reference: current.reference,
                customer_name: current.customer_snapshot?.full_name ?? null,
                product_title: current.product_snapshot?.product_title ?? null,
                variant_title: current.product_snapshot?.variant_title ?? null,
              },
              previous_state: {
                planned_end_at: toISOStringOrNull(previous.planned_end_at),
              },
              new_state: {
                planned_end_at: toISOStringOrNull(current.planned_end_at),
              },
              reason: input.reason ?? null,
              metadata: {
                source: input.source,
              },
              dedupe: {
                scope: "subscription",
                target_id: current.id,
                qualifier: toISOStringOrNull(current.updated_at),
              },
            }),
          }
        }
      )

      createSubscriptionLogEventStep(logInput)
    })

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
      name: "release-schedule-subscription-end-renewal-lock",
    })

    return new WorkflowResponse({
      subscription: change.current,
      changed: change.changed,
      renewal_cycle,
    })
  }
)

export default scheduleSubscriptionEndWorkflow
