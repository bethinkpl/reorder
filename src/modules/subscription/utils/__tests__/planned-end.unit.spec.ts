import { MedusaError } from "@medusajs/framework/utils"
import { FrequencyInterval } from "../../../../common/types/frequency-interval"
import { SubscriptionStatus } from "../../types"
import {
  assertPlannedEndAtAcceptable,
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
