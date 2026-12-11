import { SubscriptionStatus } from "../../../subscription/types"
import {
  shouldSubscriptionHaveUpcomingRenewalCycle,
  type UpcomingRenewalSubscriptionRecord,
} from "../upcoming-cycle"

function buildSubscription(
  overrides: Partial<UpcomingRenewalSubscriptionRecord> = {}
): UpcomingRenewalSubscriptionRecord {
  return {
    id: "sub_1",
    status: SubscriptionStatus.ACTIVE,
    next_renewal_at: new Date("2026-12-14T10:00:00.000Z"),
    cancelled_at: null,
    cancel_effective_at: null,
    planned_end_at: null,
    pending_update_data: null,
    ...overrides,
  }
}

describe("shouldSubscriptionHaveUpcomingRenewalCycle with a planned end", () => {
  it("keeps the renewal scheduled before the planned end", () => {
    expect(
      shouldSubscriptionHaveUpcomingRenewalCycle(
        buildSubscription({ planned_end_at: new Date("2026-12-15T00:00:00.000Z") })
      )
    ).toBe(true)
  })

  it.each([
    ["on", "2026-12-14T10:00:00.000Z"],
    ["after", "2026-12-14T09:00:00.000Z"],
  ])("drops a renewal falling %s the planned end", (_, plannedEndAt) => {
    expect(
      shouldSubscriptionHaveUpcomingRenewalCycle(
        buildSubscription({ planned_end_at: new Date(plannedEndAt) })
      )
    ).toBe(false)
  })

  it("keeps the renewal when no end is planned", () => {
    expect(shouldSubscriptionHaveUpcomingRenewalCycle(buildSubscription())).toBe(true)
  })
})
