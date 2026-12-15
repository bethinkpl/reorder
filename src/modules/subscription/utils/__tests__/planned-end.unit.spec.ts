import { MedusaError } from "@medusajs/framework/utils"
import { FrequencyInterval } from "../../../../common/types/frequency-interval"
import { SubscriptionStatus } from "../../types"
import {
  assertPlannedEndAtAcceptable,
  assertPlannedEndAtNotBeforeMinimum,
  calculateMinimumEndAt,
  getEffectiveNextRenewalAtBeforePlannedEnd,
  isRenewalBlockedByPlannedEnd,
  PLANNED_END_MAX_YEARS_AHEAD,
  projectPlannedEnd,
} from "../planned-end"

const monthly = {
  frequency_interval: FrequencyInterval.MONTH,
  frequency_value: 1,
}

describe("isRenewalBlockedByPlannedEnd", () => {
  it.each([
    ["before the planned end", "2026-12-14T10:00:00.000Z", false],
    ["exactly at the planned end", "2026-12-15T00:00:00.000Z", true],
    ["after the planned end", "2026-12-16T00:00:00.000Z", true],
  ])("treats a renewal %s", (_, renewalAt, blocked) => {
    expect(
      isRenewalBlockedByPlannedEnd("2026-12-15T00:00:00.000Z", renewalAt)
    ).toBe(blocked)
  })

  it("never blocks without a planned end or a renewal date", () => {
    expect(isRenewalBlockedByPlannedEnd(null, "2026-12-14T10:00:00.000Z")).toBe(false)
    expect(isRenewalBlockedByPlannedEnd("2026-12-15T00:00:00.000Z", null)).toBe(false)
  })
})

describe("calculateMinimumEndAt", () => {
  const startedAt = new Date("2026-12-31T10:00:00.000Z")

  it.each([null, undefined, 0])("has no minimum end for %s cycles", (minimumCycles) => {
    expect(
      calculateMinimumEndAt({
        started_at: startedAt,
        trial_days: 0,
        minimum_cycles: minimumCycles,
        ...monthly,
      })
    ).toBeNull()
  })

  it.each([
    [1, "2027-01-31T10:00:00.000Z"],
    [2, "2027-02-28T10:00:00.000Z"],
    [3, "2027-03-28T10:00:00.000Z"],
  ])("ends %i monthly cycles where the renewal chain does", (minimumCycles, minimumEndAt) => {
    expect(
      calculateMinimumEndAt({
        started_at: startedAt,
        trial_days: 0,
        minimum_cycles: minimumCycles,
        ...monthly,
      })?.toISOString()
    ).toBe(minimumEndAt)
  })

  it("follows the subscription's cadence", () => {
    expect(
      calculateMinimumEndAt({
        started_at: new Date("2027-01-17T10:00:00.000Z"),
        trial_days: 0,
        minimum_cycles: 3,
        frequency_interval: FrequencyInterval.WEEK,
        frequency_value: 2,
      })?.toISOString()
    ).toBe("2027-02-28T10:00:00.000Z")
  })

  it("counts from the end of a trial", () => {
    expect(
      calculateMinimumEndAt({
        started_at: new Date("2027-01-01T10:00:00.000Z"),
        trial_days: 30,
        minimum_cycles: 2,
        ...monthly,
      })?.toISOString()
    ).toBe("2027-02-28T10:00:00.000Z")
  })

  describe(`limit of ${PLANNED_END_MAX_YEARS_AHEAD} years from the start`, () => {
    const limitStartedAt = new Date("2027-01-15T10:00:00.000Z")

    it.each([
      ["monthly", 120, FrequencyInterval.MONTH, 1, "2037-01-15T10:00:00.000Z"],
      ["yearly", 10, FrequencyInterval.YEAR, 1, "2037-01-15T10:00:00.000Z"],
    ])("accepts a %s minimum ending exactly on the limit", (_, minimumCycles, interval, value, minimumEndAt) => {
      expect(
        calculateMinimumEndAt({
          started_at: limitStartedAt,
          trial_days: 0,
          minimum_cycles: minimumCycles,
          frequency_interval: interval,
          frequency_value: value,
        })?.toISOString()
      ).toBe(minimumEndAt)
    })

    it.each([
      ["one more monthly cycle", 121, 0, FrequencyInterval.MONTH, 1],
      ["one more yearly cycle", 11, 0, FrequencyInterval.YEAR, 1],
      ["a trial pushing the last cycle past it", 120, 40, FrequencyInterval.MONTH, 1],
      ["a single cycle longer than the limit", 1, 0, FrequencyInterval.YEAR, 11],
      ["a cycle count far past Date's range", 300000, 0, FrequencyInterval.YEAR, 1],
      ["a cycle count too large to iterate", 1_000_000_000, 0, FrequencyInterval.DAY, 1],
    ])("refuses %s", (_, minimumCycles, trialDays, interval, value) => {
      expect(() =>
        calculateMinimumEndAt({
          started_at: limitStartedAt,
          trial_days: trialDays,
          minimum_cycles: minimumCycles,
          frequency_interval: interval,
          frequency_value: value,
        })
      ).toThrow(
        expect.objectContaining({
          type: MedusaError.Types.INVALID_DATA,
          message: `A minimum of ${minimumCycles} billing periods at frequency '${interval}:${value}' is longer than ${PLANNED_END_MAX_YEARS_AHEAD} years`,
        })
      )
    })
  })
})

describe("assertPlannedEndAtNotBeforeMinimum", () => {
  const minimumEndAt = "2027-03-28T10:00:00.000Z"

  it.each([
    ["exactly at the minimum end", "2027-03-28T10:00:00.000Z"],
    ["after the minimum end", "2027-04-01T00:00:00.000Z"],
  ])("accepts an end %s", (_, plannedEndAt) => {
    expect(() =>
      assertPlannedEndAtNotBeforeMinimum(new Date(plannedEndAt), minimumEndAt)
    ).not.toThrow()
  })

  it("accepts any end without a minimum", () => {
    expect(() =>
      assertPlannedEndAtNotBeforeMinimum(new Date("2027-01-01T00:00:00.000Z"), null)
    ).not.toThrow()
  })

  it("refuses an end before the minimum end", () => {
    expect(() =>
      assertPlannedEndAtNotBeforeMinimum(
        new Date("2027-03-28T09:59:59.999Z"),
        minimumEndAt
      )
    ).toThrow(
      expect.objectContaining({
        type: MedusaError.Types.INVALID_DATA,
        message: "The end date can't be before the minimum subscription period ends",
      })
    )
  })
})

describe("assertPlannedEndAtAcceptable", () => {
  const now = new Date("2026-12-11T12:00:00.000Z")

  it("accepts a moment in the future", () => {
    expect(() =>
      assertPlannedEndAtAcceptable(new Date("2026-12-15T00:00:00.000Z"), now)
    ).not.toThrow()
  })

  it.each([
    ["now", now, "The end date must be in the future"],
    [
      "a past moment",
      new Date("2026-12-10T00:00:00.000Z"),
      "The end date must be in the future",
    ],
    ["an invalid date", new Date("not a date"), "The end date must be a valid date"],
    [
      `more than ${PLANNED_END_MAX_YEARS_AHEAD} years ahead`,
      new Date("2036-12-11T12:00:01.000Z"),
      `The end date can't be more than ${PLANNED_END_MAX_YEARS_AHEAD} years ahead`,
    ],
  ])("refuses %s", (_, plannedEndAt, message) => {
    expect(() => assertPlannedEndAtAcceptable(plannedEndAt, now)).toThrow(
      expect.objectContaining({ type: MedusaError.Types.INVALID_DATA, message })
    )
  })
})

describe("getEffectiveNextRenewalAtBeforePlannedEnd", () => {
  it("keeps a renewal before the planned end", () => {
    expect(
      getEffectiveNextRenewalAtBeforePlannedEnd({
        ...monthly,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        skip_next_cycle: false,
        planned_end_at: "2026-12-15T00:00:00.000Z",
      })?.toISOString()
    ).toBe("2026-12-14T10:00:00.000Z")
  })

  it("hides a renewal the planned end blocks", () => {
    expect(
      getEffectiveNextRenewalAtBeforePlannedEnd({
        ...monthly,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        skip_next_cycle: false,
        planned_end_at: "2026-12-14T10:00:00.000Z",
      })
    ).toBeNull()
  })

  it("checks the renewal that follows a skipped one", () => {
    expect(
      getEffectiveNextRenewalAtBeforePlannedEnd({
        ...monthly,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        skip_next_cycle: true,
        planned_end_at: "2027-01-01T00:00:00.000Z",
      })
    ).toBeNull()
  })
})

describe("projectPlannedEnd", () => {
  const base = {
    ...monthly,
    status: SubscriptionStatus.ACTIVE,
    skip_next_cycle: false,
  }

  it("charges a renewal the day before the planned end and extends access past it", () => {
    expect(
      projectPlannedEnd({
        ...base,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        planned_end_at: "2026-12-15T00:00:00.000Z",
      })
    ).toEqual({
      planned_end_at: "2026-12-15T00:00:00.000Z",
      last_charge_at: "2026-12-14T10:00:00.000Z",
      access_ends_at: "2027-01-14T10:00:00.000Z",
    })
  })

  it("charges nothing more when the planned end falls in the current period", () => {
    expect(
      projectPlannedEnd({
        ...base,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        planned_end_at: "2026-12-12T00:00:00.000Z",
      })
    ).toEqual({
      planned_end_at: "2026-12-12T00:00:00.000Z",
      last_charge_at: null,
      access_ends_at: "2026-12-14T10:00:00.000Z",
    })
  })

  it("doesn't charge a renewal falling exactly on the planned end", () => {
    expect(
      projectPlannedEnd({
        ...base,
        next_renewal_at: "2026-12-15T00:00:00.000Z",
        planned_end_at: "2026-12-15T00:00:00.000Z",
      })
    ).toMatchObject({
      last_charge_at: null,
      access_ends_at: "2026-12-15T00:00:00.000Z",
    })
  })

  it("steps through several renewals before the planned end", () => {
    expect(
      projectPlannedEnd({
        ...base,
        next_renewal_at: "2027-01-14T10:00:00.000Z",
        planned_end_at: "2027-04-01T00:00:00.000Z",
      })
    ).toMatchObject({
      last_charge_at: "2027-03-14T10:00:00.000Z",
      access_ends_at: "2027-04-14T10:00:00.000Z",
    })
  })

  it("clamps month ends the way renewals do", () => {
    expect(
      projectPlannedEnd({
        ...base,
        next_renewal_at: "2027-01-31T10:00:00.000Z",
        planned_end_at: "2027-03-15T00:00:00.000Z",
      })
    ).toMatchObject({
      last_charge_at: "2027-02-28T10:00:00.000Z",
      access_ends_at: "2027-03-28T10:00:00.000Z",
    })
  })

  it("doesn't count a skipped renewal as a charge", () => {
    expect(
      projectPlannedEnd({
        ...base,
        skip_next_cycle: true,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        planned_end_at: "2027-02-01T00:00:00.000Z",
      })
    ).toMatchObject({
      last_charge_at: "2027-01-14T10:00:00.000Z",
      access_ends_at: "2027-02-14T10:00:00.000Z",
    })
  })

  it("projects no charges for a paused subscription", () => {
    expect(
      projectPlannedEnd({
        ...base,
        status: SubscriptionStatus.PAUSED,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        planned_end_at: "2027-02-01T00:00:00.000Z",
      })
    ).toEqual({
      planned_end_at: "2027-02-01T00:00:00.000Z",
      last_charge_at: null,
      access_ends_at: null,
    })
  })

  it.each([
    ["no planned end is set", SubscriptionStatus.ACTIVE, null],
    ["the subscription has ended", SubscriptionStatus.CANCELLED, "2026-12-15T00:00:00.000Z"],
  ])("returns null when %s", (_, status, plannedEndAt) => {
    expect(
      projectPlannedEnd({
        ...base,
        status,
        next_renewal_at: "2026-12-14T10:00:00.000Z",
        planned_end_at: plannedEndAt,
      })
    ).toBeNull()
  })
})
