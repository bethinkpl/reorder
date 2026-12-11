import type { MedusaContainer } from "@medusajs/framework/types"
import { DUNNING_MODULE } from "../../modules/dunning"
import type DunningModuleService from "../../modules/dunning/service"
import { CHARGE_IN_FLIGHT_DUNNING_CASE_STATUSES } from "../../modules/dunning/types"
import { RENEWAL_MODULE } from "../../modules/renewal"
import type RenewalModuleService from "../../modules/renewal/service"
import {
  CHARGE_IN_FLIGHT_RENEWAL_CYCLE_STATUSES,
  RenewalCycleStatus,
} from "../../modules/renewal/types"
import { SubscriptionStatus } from "../../modules/subscription/types"

export const PLANNED_END_ENDABLE_STATUSES: readonly SubscriptionStatus[] = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAUSED,
]

export type PlannedEndCandidate = {
  id: string
  status: SubscriptionStatus
  planned_end_at: Date | string | null
}

type RenewalCycleRecord = {
  id: string
  status: RenewalCycleStatus
  scheduled_for: Date | string
}

export async function findPlannedEndBlocker(
  container: MedusaContainer,
  subscription: PlannedEndCandidate,
  now: Date
): Promise<string | null> {
  if (!subscription.planned_end_at) {
    return "no planned end is set"
  }

  const plannedEndAt = new Date(subscription.planned_end_at)

  if (plannedEndAt.getTime() > now.getTime()) {
    return "the planned end is still in the future"
  }

  if (!PLANNED_END_ENDABLE_STATUSES.includes(subscription.status)) {
    return `status is '${subscription.status}'`
  }

  const [cycles, dunningCases] = await Promise.all([
    container.resolve<RenewalModuleService>(RENEWAL_MODULE).listRenewalCycles(
      {
        subscription_id: subscription.id,
        status: [
          RenewalCycleStatus.SCHEDULED,
          ...CHARGE_IN_FLIGHT_RENEWAL_CYCLE_STATUSES,
        ],
      },
      { select: ["id", "status", "scheduled_for"] }
    ) as Promise<RenewalCycleRecord[]>,
    container.resolve<DunningModuleService>(DUNNING_MODULE).listDunningCases(
      {
        subscription_id: subscription.id,
        status: [...CHARGE_IN_FLIGHT_DUNNING_CASE_STATUSES],
      },
      { select: ["id"], take: 1 }
    ),
  ])

  if (
    dunningCases.length ||
    cycles.some((cycle) => cycle.status !== RenewalCycleStatus.SCHEDULED)
  ) {
    return "a renewal payment is in progress"
  }

  if (
    cycles.some(
      (cycle) =>
        new Date(cycle.scheduled_for).getTime() < plannedEndAt.getTime()
    )
  ) {
    return "a renewal scheduled before the planned end is still due"
  }

  return null
}
