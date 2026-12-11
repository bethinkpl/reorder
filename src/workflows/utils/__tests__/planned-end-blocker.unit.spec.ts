import type { MedusaContainer } from "@medusajs/framework/types"
import { DUNNING_MODULE } from "../../../modules/dunning"
import { RENEWAL_MODULE } from "../../../modules/renewal"
import { RenewalCycleStatus } from "../../../modules/renewal/types"
import { SubscriptionStatus } from "../../../modules/subscription/types"
import { findPlannedEndBlocker, type PlannedEndCandidate } from "../planned-end-blocker"

const now = new Date("2026-12-15T01:00:00.000Z")

function buildContainer(options: { cycles?: object[], cases?: object[] } = {}) {
  const listRenewalCycles = jest.fn(async () => options.cycles ?? [])
  const services: Record<string, object> = {
    [RENEWAL_MODULE]: { listRenewalCycles },
    [DUNNING_MODULE]: { listDunningCases: async () => options.cases ?? [] },
  }

  return {
    listRenewalCycles,
    container: { resolve: (key: string) => services[key] } as unknown as MedusaContainer,
  }
}

function buildCandidate(overrides: Partial<PlannedEndCandidate> = {}): PlannedEndCandidate {
  return {
    id: "sub_1",
    status: SubscriptionStatus.ACTIVE,
    planned_end_at: "2026-12-15T00:00:00.000Z",
    ...overrides,
  }
}

describe("findPlannedEndBlocker", () => {
  it("lets an active subscription end once nothing before the planned end is pending", async () => {
    const { container } = buildContainer()

    await expect(findPlannedEndBlocker(container, buildCandidate(), now)).resolves.toBeNull()
  })

  it("lets a paused subscription end", async () => {
    const { container } = buildContainer()

    await expect(
      findPlannedEndBlocker(container, buildCandidate({ status: SubscriptionStatus.PAUSED }), now)
    ).resolves.toBeNull()
  })

  it.each([
    ["no planned end is set", { planned_end_at: null }, "no planned end is set"],
    [
      "the planned end is ahead",
      { planned_end_at: "2026-12-16T00:00:00.000Z" },
      "the planned end is still in the future",
    ],
    ["the subscription is in dunning", { status: SubscriptionStatus.PAST_DUE }, "status is 'past_due'"],
    ["the subscription is already cancelled", { status: SubscriptionStatus.CANCELLED }, "status is 'cancelled'"],
  ])("waits when %s", async (_, overrides, reason) => {
    const { container, listRenewalCycles } = buildContainer()

    await expect(
      findPlannedEndBlocker(container, buildCandidate(overrides), now)
    ).resolves.toBe(reason)
    expect(listRenewalCycles).not.toHaveBeenCalled()
  })

  it("waits for a renewal scheduled before the planned end", async () => {
    const { container } = buildContainer({
      cycles: [
        {
          id: "cyc_1",
          status: RenewalCycleStatus.SCHEDULED,
          scheduled_for: "2026-12-14T10:00:00.000Z",
        },
      ],
    })

    await expect(findPlannedEndBlocker(container, buildCandidate(), now)).resolves.toBe(
      "a renewal scheduled before the planned end is still due"
    )
  })

  it("ignores a leftover cycle at or after the planned end", async () => {
    const { container } = buildContainer({
      cycles: [
        {
          id: "cyc_1",
          status: RenewalCycleStatus.SCHEDULED,
          scheduled_for: "2026-12-15T00:00:00.000Z",
        },
      ],
    })

    await expect(findPlannedEndBlocker(container, buildCandidate(), now)).resolves.toBeNull()
  })

  it.each([
    [
      "a renewal charge",
      {
        cycles: [
          {
            id: "cyc_1",
            status: RenewalCycleStatus.AWAITING_PAYMENT,
            scheduled_for: "2026-12-14T10:00:00.000Z",
          },
        ],
      },
    ],
    ["a dunning charge", { cases: [{ id: "dun_1" }] }],
  ])("waits while %s is in flight", async (_, options) => {
    const { container } = buildContainer(options)

    await expect(findPlannedEndBlocker(container, buildCandidate(), now)).resolves.toBe(
      "a renewal payment is in progress"
    )
  })
})
