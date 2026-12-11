import type { MedusaContainer } from "@medusajs/framework/types"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import type SubscriptionModuleService from "../../modules/subscription/service"
import { endSubscriptionAtPlannedDateWorkflow } from "../end-subscription-at-planned-date"
import {
  findPlannedEndBlocker,
  PLANNED_END_ENDABLE_STATUSES,
  type PlannedEndCandidate,
} from "./planned-end-blocker"

export const DEFAULT_PLANNED_END_BATCH_SIZE = 200

export type EndDuePlannedSubscriptionsResult = {
  scanned: number
  ended: string[]
  skipped: { id: string, reason: string }[]
  failed: { id: string, message: string }[]
}

export async function endDuePlannedSubscriptions(
  container: MedusaContainer,
  options: { now?: Date, batch_size?: number } = {}
): Promise<EndDuePlannedSubscriptionsResult> {
  const now = options.now ?? new Date()
  const batchSize = options.batch_size ?? DEFAULT_PLANNED_END_BATCH_SIZE
  const subscriptionModule =
    container.resolve<SubscriptionModuleService>(SUBSCRIPTION_MODULE)

  const subscriptions = (await subscriptionModule.listSubscriptions(
    {
      status: [...PLANNED_END_ENDABLE_STATUSES],
      planned_end_at: { $lte: now },
    },
    {
      select: ["id", "status", "planned_end_at"],
      take: batchSize,
      order: { planned_end_at: "ASC" },
    }
  )) as PlannedEndCandidate[]

  const ended: string[] = []
  const skipped: { id: string, reason: string }[] = []
  const failed: { id: string, message: string }[] = []

  for (const subscription of subscriptions) {
    try {
      const blocker = await findPlannedEndBlocker(container, subscription, now)

      if (blocker) {
        skipped.push({ id: subscription.id, reason: blocker })
        continue
      }

      await endSubscriptionAtPlannedDateWorkflow(container).run({
        input: { subscription_id: subscription.id },
      })
      ended.push(subscription.id)
    } catch (error) {
      failed.push({
        id: subscription.id,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return {
    scanned: subscriptions.length,
    ended,
    skipped,
    failed,
  }
}
