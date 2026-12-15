import { FrequencyInterval } from "../../../common/types/frequency-interval"
import { calculateFirstRenewal } from "../../../common/utils/first-renewal"
import { CHARGEABLE_SUBSCRIPTION_STATUSES, SubscriptionStatus } from "../types"
import {
  addSubscriptionCadence,
  getEffectiveNextRenewalAt,
} from "./effective-next-renewal"
import { subscriptionErrors } from "./errors"

export const PLANNED_END_MAX_YEARS_AHEAD = 10

export const PLANNED_END_SCHEDULABLE_STATUSES: readonly SubscriptionStatus[] = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
  SubscriptionStatus.PAUSED,
]

type DateInput = string | Date | null | undefined

export type PlannedEndProjection = {
  planned_end_at: string
  last_charge_at: string | null
  access_ends_at: string | null
}

function toValidDate(value: DateInput) {
  if (!value) {
    return null
  }

  const date = new Date(value)

  return Number.isNaN(date.getTime()) ? null : date
}

export function isRenewalBlockedByPlannedEnd(
  plannedEndAt: DateInput,
  renewalAt: DateInput
) {
  const plannedEnd = toValidDate(plannedEndAt)
  const renewal = toValidDate(renewalAt)

  if (!plannedEnd || !renewal) {
    return false
  }

  return plannedEnd.getTime() <= renewal.getTime()
}

export function getEffectiveNextRenewalAtBeforePlannedEnd(
  input: Parameters<typeof getEffectiveNextRenewalAt>[0] & {
    planned_end_at: DateInput
  }
) {
  const effectiveNextRenewalAt = getEffectiveNextRenewalAt(input)

  if (
    !effectiveNextRenewalAt ||
    isRenewalBlockedByPlannedEnd(input.planned_end_at, effectiveNextRenewalAt)
  ) {
    return null
  }

  return effectiveNextRenewalAt
}

export function assertPlannedEndAtAcceptable(plannedEndAt: Date, now: Date) {
  if (Number.isNaN(plannedEndAt.getTime())) {
    throw subscriptionErrors.invalidData("The end date must be a valid date")
  }

  if (plannedEndAt.getTime() <= now.getTime()) {
    throw subscriptionErrors.invalidData("The end date must be in the future")
  }

  if (plannedEndAt.getTime() > getLatestPlannedEndAt(now).getTime()) {
    throw subscriptionErrors.invalidData(
      `The end date can't be more than ${PLANNED_END_MAX_YEARS_AHEAD} years ahead`
    )
  }
}

function getLatestPlannedEndAt(now: Date) {
  const latest = new Date(now)
  latest.setUTCFullYear(latest.getUTCFullYear() + PLANNED_END_MAX_YEARS_AHEAD)

  return latest
}

export function calculateMinimumEndAt(input: {
  started_at: Date
  trial_days: number
  minimum_cycles: number | null | undefined
  frequency_interval: FrequencyInterval
  frequency_value: number
}) {
  if (!input.minimum_cycles) {
    return null
  }

  const latest = getLatestPlannedEndAt(input.started_at)
  const isWithinLimit = (date: Date) => date.getTime() <= latest.getTime()
  let minimumEndAt = calculateFirstRenewal(input).next_renewal_at

  for (
    let cycle = 1;
    cycle < input.minimum_cycles && isWithinLimit(minimumEndAt);
    cycle += 1
  ) {
    minimumEndAt = addSubscriptionCadence(
      minimumEndAt,
      input.frequency_interval,
      input.frequency_value
    )
  }

  if (!isWithinLimit(minimumEndAt)) {
    throw subscriptionErrors.invalidData(
      `A minimum of ${input.minimum_cycles} billing periods at frequency '${input.frequency_interval}:${input.frequency_value}' is longer than ${PLANNED_END_MAX_YEARS_AHEAD} years`
    )
  }

  return minimumEndAt
}

export function assertPlannedEndAtNotBeforeMinimum(
  plannedEndAt: Date,
  minimumEndAt: DateInput
) {
  const minimumEnd = toValidDate(minimumEndAt)

  if (minimumEnd && plannedEndAt.getTime() < minimumEnd.getTime()) {
    throw subscriptionErrors.invalidData(
      "The end date can't be before the minimum subscription period ends"
    )
  }
}

export function projectPlannedEnd(input: {
  status: string
  planned_end_at: DateInput
  next_renewal_at: DateInput
  skip_next_cycle: boolean
  frequency_interval: FrequencyInterval
  frequency_value: number
}): PlannedEndProjection | null {
  const plannedEndAt = toValidDate(input.planned_end_at)

  if (
    !plannedEndAt ||
    !PLANNED_END_SCHEDULABLE_STATUSES.includes(input.status as SubscriptionStatus)
  ) {
    return null
  }

  const nextRenewalAt = toValidDate(input.next_renewal_at)

  if (
    !nextRenewalAt ||
    !CHARGEABLE_SUBSCRIPTION_STATUSES.includes(input.status as SubscriptionStatus)
  ) {
    return {
      planned_end_at: plannedEndAt.toISOString(),
      last_charge_at: null,
      access_ends_at: null,
    }
  }

  let renewalAt = nextRenewalAt
  let skipNext = input.skip_next_cycle
  let lastChargeAt: Date | null = null

  while (renewalAt.getTime() < plannedEndAt.getTime()) {
    if (skipNext) {
      skipNext = false
    } else {
      lastChargeAt = renewalAt
    }

    renewalAt = addSubscriptionCadence(
      renewalAt,
      input.frequency_interval,
      input.frequency_value
    )
  }

  const accessEndsAt = lastChargeAt
    ? addSubscriptionCadence(
        lastChargeAt,
        input.frequency_interval,
        input.frequency_value
      )
    : nextRenewalAt

  return {
    planned_end_at: plannedEndAt.toISOString(),
    last_charge_at: lastChargeAt?.toISOString() ?? null,
    access_ends_at: accessEndsAt.toISOString(),
  }
}
