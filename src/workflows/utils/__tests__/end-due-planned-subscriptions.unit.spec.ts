import type { MedusaContainer } from "@medusajs/framework/types"
import { DUNNING_MODULE } from "../../../modules/dunning"
import { RENEWAL_MODULE } from "../../../modules/renewal"
import { RenewalCycleStatus } from "../../../modules/renewal/types"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import { SubscriptionStatus } from "../../../modules/subscription/types"
import { endDuePlannedSubscriptions } from "../end-due-planned-subscriptions"

const endSubscriptionRun = jest.fn(
  async (_input: { input: { subscription_id: string } }) => ({ result: {} })
)

jest.mock("../../end-subscription-at-planned-date", () => ({
  endSubscriptionAtPlannedDateWorkflow: () => ({
    run: (input: { input: { subscription_id: string } }) => endSubscriptionRun(input),
  }),
}))

const now = new Date("2026-12-15T01:00:00.000Z")

function buildContainer(options: {
  subscriptions: object[]
  cyclesBySubscription?: Record<string, object[]>
}) {
  const listSubscriptions = jest.fn(async () => options.subscriptions)
  const services: Record<string, object> = {
    [SUBSCRIPTION_MODULE]: { listSubscriptions },
    [RENEWAL_MODULE]: {
      listRenewalCycles: async ({ subscription_id }: { subscription_id: string }) =>
        options.cyclesBySubscription?.[subscription_id] ?? [],
    },
    [DUNNING_MODULE]: { listDunningCases: async () => [] },
  }

  return {
    listSubscriptions,
    container: { resolve: (key: string) => services[key] } as unknown as MedusaContainer,
  }
}

describe("endDuePlannedSubscriptions", () => {
  beforeEach(() => {
    endSubscriptionRun.mockReset()
    endSubscriptionRun.mockResolvedValue({ result: {} })
  })

  it("selects active and paused subscriptions whose planned end has passed, oldest first", async () => {
    const { container, listSubscriptions } = buildContainer({ subscriptions: [] })

    await endDuePlannedSubscriptions(container, { now, batch_size: 50 })

    expect(listSubscriptions).toHaveBeenCalledWith(
      {
        status: [SubscriptionStatus.ACTIVE, SubscriptionStatus.PAUSED],
        planned_end_at: { $lte: now },
      },
      expect.objectContaining({ take: 50, order: { planned_end_at: "ASC" } })
    )
  })

  it("ends the due ones and skips those still waiting for a renewal", async () => {
    const { container } = buildContainer({
      subscriptions: [
        { id: "sub_due", status: SubscriptionStatus.ACTIVE, planned_end_at: "2026-12-15T00:00:00.000Z" },
        { id: "sub_waiting", status: SubscriptionStatus.ACTIVE, planned_end_at: "2026-12-15T00:00:00.000Z" },
      ],
      cyclesBySubscription: {
        sub_waiting: [
          {
            id: "cyc_1",
            status: RenewalCycleStatus.SCHEDULED,
            scheduled_for: "2026-12-14T10:00:00.000Z",
          },
        ],
      },
    })

    const result = await endDuePlannedSubscriptions(container, { now })

    expect(result).toEqual({
      scanned: 2,
      ended: ["sub_due"],
      skipped: [
        { id: "sub_waiting", reason: "a renewal scheduled before the planned end is still due" },
      ],
      failed: [],
    })
    expect(endSubscriptionRun).toHaveBeenCalledTimes(1)
    expect(endSubscriptionRun).toHaveBeenCalledWith({ input: { subscription_id: "sub_due" } })
  })

  it("reports a failed end and carries on with the batch", async () => {
    endSubscriptionRun
      .mockRejectedValueOnce(new Error("lock busy"))
      .mockResolvedValueOnce({ result: {} })
    const { container } = buildContainer({
      subscriptions: [
        { id: "sub_1", status: SubscriptionStatus.ACTIVE, planned_end_at: "2026-12-15T00:00:00.000Z" },
        { id: "sub_2", status: SubscriptionStatus.PAUSED, planned_end_at: "2026-12-15T00:00:00.000Z" },
      ],
    })

    const result = await endDuePlannedSubscriptions(container, { now })

    expect(result.failed).toEqual([{ id: "sub_1", message: "lock busy" }])
    expect(result.ended).toEqual(["sub_2"])
  })
})
