import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import path from "path"
import { ACTIVITY_LOG_MODULE } from "../../src/modules/activity-log"
import type ActivityLogModuleService from "../../src/modules/activity-log/service"
import { ActivityLogEventType } from "../../src/modules/activity-log/types"
import { RENEWAL_MODULE } from "../../src/modules/renewal"
import type RenewalModuleService from "../../src/modules/renewal/service"
import { RenewalCycleStatus } from "../../src/modules/renewal/types"
import { SUBSCRIPTION_MODULE } from "../../src/modules/subscription"
import type SubscriptionModuleService from "../../src/modules/subscription/service"
import { SubscriptionStatus } from "../../src/modules/subscription/types"
import { RENEWAL_PAYMENT_IN_PROGRESS } from "../../src/workflows/utils/assert-no-charge-in-flight"
import { endDuePlannedSubscriptions } from "../../src/workflows/utils/end-due-planned-subscriptions"
import {
  ensureNextRenewalCycleWorkflow,
  processRenewalCycleWorkflow,
} from "../../src/workflows"
import {
  createAdminAuthHeaders,
  createStoreCustomerHeaders,
  createSubscriptionSeed,
} from "../helpers/subscription-fixtures"
import { createRenewalCycleSeed } from "../helpers/renewal-fixtures"

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function inDays(days: number) {
  return new Date(Date.now() + days * DAY_MS)
}

function addMonthUtc(date: Date) {
  const next = new Date(date)
  next.setUTCMonth(next.getUTCMonth() + 1)
  return next
}

medusaIntegrationTestRunner({
  medusaConfigFile: path.resolve(process.cwd(), "integration-tests"),
  env: {
    JWT_SECRET: "supersecret",
    COOKIE_SECRET: "supersecret",
  },
  testSuite: ({ api, getContainer }) => {
    const subscriptions = () =>
      getContainer().resolve<SubscriptionModuleService>(SUBSCRIPTION_MODULE)
    const renewals = () =>
      getContainer().resolve<RenewalModuleService>(RENEWAL_MODULE)
    const activityLog = () =>
      getContainer().resolve<ActivityLogModuleService>(ACTIVITY_LOG_MODULE)

    async function seedWithUpcomingCycle(
      container: MedusaContainer,
      input: Parameters<typeof createSubscriptionSeed>[1]
    ) {
      const subscription = await createSubscriptionSeed(container, input)

      await ensureNextRenewalCycleWorkflow(container).run({
        input: { subscription_id: subscription.id },
      })

      return subscription
    }

    async function scheduledCycles(subscriptionId: string) {
      return await renewals().listRenewalCycles({
        subscription_id: subscriptionId,
        status: RenewalCycleStatus.SCHEDULED,
      })
    }

    async function logsOf(subscriptionId: string, eventType: ActivityLogEventType) {
      return await activityLog().listSubscriptionLogs({
        subscription_id: subscriptionId,
        event_type: eventType,
      })
    }

    async function setPlannedEndDirectly(id: string, plannedEndAt: Date) {
      await subscriptions().updateSubscriptions({ id, planned_end_at: plannedEndAt })
    }

    describe("POST /admin/subscriptions/:id/schedule-end", () => {
      it("stops renewals when the end falls inside the current period", async () => {
        const container = getContainer()
        const headers = await createAdminAuthHeaders(container)
        const nextRenewalAt = inDays(5)
        const subscription = await seedWithUpcomingCycle(container, {
          reference: "SUB-END-001",
          next_renewal_at: nextRenewalAt,
        })
        const plannedEndAt = inDays(2)

        expect(await scheduledCycles(subscription.id)).toHaveLength(1)

        const response = await api.post(
          `/admin/subscriptions/${subscription.id}/schedule-end`,
          { planned_end_at: plannedEndAt.toISOString(), reason: "Stops after the exam" },
          { headers }
        )

        expect(response.status).toEqual(200)
        expect(response.data.subscription).toMatchObject({
          status: "active",
          planned_end_at: plannedEndAt.toISOString(),
          effective_next_renewal_at: null,
          planned_end: {
            planned_end_at: plannedEndAt.toISOString(),
            last_charge_at: null,
            access_ends_at: nextRenewalAt.toISOString(),
          },
        })
        expect(await scheduledCycles(subscription.id)).toHaveLength(0)

        const [log] = await logsOf(subscription.id, ActivityLogEventType.SUBSCRIPTION_END_SCHEDULED)
        expect(log).toMatchObject({
          reason: "Stops after the exam",
          metadata: { source: "admin" },
          new_state: { planned_end_at: plannedEndAt.toISOString() },
        })
      })

      it("keeps renewals before the end and re-plans the cycle when the date moves or is cleared", async () => {
        const container = getContainer()
        const headers = await createAdminAuthHeaders(container)
        const nextRenewalAt = inDays(5)
        const subscription = await seedWithUpcomingCycle(container, {
          reference: "SUB-END-002",
          next_renewal_at: nextRenewalAt,
        })
        const url = `/admin/subscriptions/${subscription.id}/schedule-end`

        const later = await api.post(url, { planned_end_at: inDays(20).toISOString() }, { headers })

        expect(later.data.subscription).toMatchObject({
          effective_next_renewal_at: nextRenewalAt.toISOString(),
          planned_end: {
            last_charge_at: nextRenewalAt.toISOString(),
            access_ends_at: addMonthUtc(nextRenewalAt).toISOString(),
          },
        })
        expect(await scheduledCycles(subscription.id)).toHaveLength(1)

        await api.post(url, { planned_end_at: inDays(3).toISOString() }, { headers })
        expect(await scheduledCycles(subscription.id)).toHaveLength(0)

        const cleared = await api.post(url, { planned_end_at: null }, { headers })
        expect(cleared.data.subscription).toMatchObject({
          planned_end_at: null,
          planned_end: null,
          effective_next_renewal_at: nextRenewalAt.toISOString(),
        })
        expect(await scheduledCycles(subscription.id)).toEqual([
          expect.objectContaining({ scheduled_for: nextRenewalAt }),
        ])

        await api.post(url, { planned_end_at: null }, { headers })
        expect(await logsOf(subscription.id, ActivityLogEventType.SUBSCRIPTION_END_CLEARED)).toHaveLength(1)
        expect(await logsOf(subscription.id, ActivityLogEventType.SUBSCRIPTION_END_SCHEDULED)).toHaveLength(2)
      })

      it.each([
        ["a past date", () => ({ planned_end_at: new Date(Date.now() - HOUR_MS).toISOString() })],
        ["a date more than 10 years ahead", () => ({ planned_end_at: inDays(11 * 366).toISOString() })],
        ["a date that isn't ISO", () => ({ planned_end_at: "15.12.2026" })],
        ["no planned_end_at", () => ({ reason: "missing date" })],
      ])("refuses %s with 400", async (_, body) => {
        const container = getContainer()
        const headers = await createAdminAuthHeaders(container)
        const subscription = await createSubscriptionSeed(container, {
          reference: `SUB-END-400-${Date.now()}`,
        })

        await expect(
          api.post(`/admin/subscriptions/${subscription.id}/schedule-end`, body(), { headers })
        ).rejects.toMatchObject({ response: { status: 400 } })
      })

      it("refuses a cancelled subscription", async () => {
        const container = getContainer()
        const headers = await createAdminAuthHeaders(container)
        const subscription = await createSubscriptionSeed(container, {
          reference: "SUB-END-003",
          status: SubscriptionStatus.CANCELLED,
        })

        await expect(
          api.post(
            `/admin/subscriptions/${subscription.id}/schedule-end`,
            { planned_end_at: inDays(2).toISOString() },
            { headers }
          )
        ).rejects.toMatchObject({ response: { status: 409 } })
      })

      it("refuses while a renewal charge is in flight and leaves the subscription as it was", async () => {
        const container = getContainer()
        const headers = await createAdminAuthHeaders(container)
        const subscription = await createSubscriptionSeed(container, {
          reference: "SUB-END-004",
        })
        await createRenewalCycleSeed(container, {
          subscription_id: subscription.id,
          scheduled_for: subscription.next_renewal_at!,
          status: RenewalCycleStatus.PROCESSING,
        })

        await expect(
          api.post(
            `/admin/subscriptions/${subscription.id}/schedule-end`,
            { planned_end_at: inDays(2).toISOString() },
            { headers }
          )
        ).rejects.toMatchObject({ response: { status: 409 } })

        const unchanged = await subscriptions().retrieveSubscription(subscription.id)
        expect(unchanged.planned_end_at).toBeNull()
      })
    })

    describe("POST /store/customers/me/subscriptions/:id/schedule-end", () => {
      it("lets the owner schedule an end sent with a time-zone offset and shows it in UTC in the list and detail", async () => {
        const container = getContainer()
        const customerId = `cus_end_owner_${Date.now()}`
        const store = { headers: await createStoreCustomerHeaders(container, customerId) }
        const nextRenewalAt = inDays(5)
        const subscription = await seedWithUpcomingCycle(container, {
          reference: "SUB-END-STORE-001",
          customer_id: customerId,
          next_renewal_at: nextRenewalAt,
        })
        const plannedEndAt = inDays(2)
        const plannedEndAtInWarsawWinter = new Date(plannedEndAt.getTime() + HOUR_MS)
          .toISOString()
          .replace("Z", "+01:00")
        const url = `/store/customers/me/subscriptions/${subscription.id}`

        const response = await api.post(
          `${url}/schedule-end`,
          { planned_end_at: plannedEndAtInWarsawWinter },
          store
        )
        const list = await api.get("/store/customers/me/subscriptions", store)

        const expected = {
          planned_end_at: plannedEndAt.toISOString(),
          effective_next_renewal_at: null,
          planned_end: {
            planned_end_at: plannedEndAt.toISOString(),
            last_charge_at: null,
            access_ends_at: nextRenewalAt.toISOString(),
          },
        }
        expect(response.status).toEqual(200)
        expect(response.data.subscription).toMatchObject(expected)
        expect(list.data.subscriptions).toEqual([expect.objectContaining(expected)])
        expect(await scheduledCycles(subscription.id)).toHaveLength(0)

        const [log] = await logsOf(subscription.id, ActivityLogEventType.SUBSCRIPTION_END_SCHEDULED)
        expect(log).toMatchObject({ actor_id: customerId, metadata: { source: "store" } })
      })

      it("hides another customer's subscription", async () => {
        const container = getContainer()
        const subscription = await createSubscriptionSeed(container, {
          reference: "SUB-END-STORE-002",
          customer_id: `cus_end_owner_${Date.now()}`,
        })
        const intruder = {
          headers: await createStoreCustomerHeaders(container, `cus_end_intruder_${Date.now()}`),
        }

        await expect(
          api.post(
            `/store/customers/me/subscriptions/${subscription.id}/schedule-end`,
            { planned_end_at: inDays(2).toISOString() },
            intruder
          )
        ).rejects.toMatchObject({ response: { status: 404 } })

        const unchanged = await subscriptions().retrieveSubscription(subscription.id)
        expect(unchanged.planned_end_at).toBeNull()
      })

      it("answers 409 with the in-flight code while a charge is in flight", async () => {
        const container = getContainer()
        const customerId = `cus_end_inflight_${Date.now()}`
        const store = { headers: await createStoreCustomerHeaders(container, customerId) }
        const subscription = await createSubscriptionSeed(container, {
          reference: "SUB-END-STORE-003",
          customer_id: customerId,
        })
        await createRenewalCycleSeed(container, {
          subscription_id: subscription.id,
          scheduled_for: subscription.next_renewal_at!,
          status: RenewalCycleStatus.AWAITING_PAYMENT,
        })

        const response = await api
          .post(
            `/store/customers/me/subscriptions/${subscription.id}/schedule-end`,
            { planned_end_at: inDays(2).toISOString() },
            store
          )
          .catch((error: { response: unknown }) => error.response)

        expect(response).toMatchObject({
          status: 409,
          data: { code: RENEWAL_PAYMENT_IN_PROGRESS },
        })
      })
    })

    describe("minimum period", () => {
      it("refuses an owner's end before the minimum period ends, accepts one on it or a clear, and returns the minimum", async () => {
        const container = getContainer()
        const customerId = `cus_end_minimum_${Date.now()}`
        const store = { headers: await createStoreCustomerHeaders(container, customerId) }
        const subscription = await seedWithUpcomingCycle(container, {
          reference: "SUB-END-MIN-001",
          customer_id: customerId,
          next_renewal_at: inDays(5),
        })
        const minimumEndAt = inDays(60)
        await subscriptions().updateSubscriptions({
          id: subscription.id,
          minimum_end_at: minimumEndAt,
        })
        const url = `/store/customers/me/subscriptions/${subscription.id}`

        const refused = await api
          .post(
            `${url}/schedule-end`,
            { planned_end_at: new Date(minimumEndAt.getTime() - 1).toISOString() },
            store
          )
          .catch((error: { response: unknown }) => error.response)

        expect(refused).toMatchObject({
          status: 400,
          data: {
            type: "invalid_data",
            message: "The end date can't be before the minimum subscription period ends",
          },
        })
        expect(
          (await subscriptions().retrieveSubscription(subscription.id)).planned_end_at
        ).toBeNull()
        expect(await logsOf(subscription.id, ActivityLogEventType.SUBSCRIPTION_END_SCHEDULED))
          .toHaveLength(0)

        const accepted = await api.post(
          `${url}/schedule-end`,
          { planned_end_at: minimumEndAt.toISOString() },
          store
        )
        const list = await api.get("/store/customers/me/subscriptions", store)

        const expected = {
          planned_end_at: minimumEndAt.toISOString(),
          minimum_end_at: minimumEndAt.toISOString(),
        }
        expect(accepted.status).toEqual(200)
        expect(accepted.data.subscription).toMatchObject(expected)
        expect(list.data.subscriptions).toEqual([expect.objectContaining(expected)])

        const cleared = await api.post(`${url}/schedule-end`, { planned_end_at: null }, store)

        expect(cleared.status).toEqual(200)
        expect(cleared.data.subscription).toMatchObject({
          planned_end_at: null,
          minimum_end_at: minimumEndAt.toISOString(),
        })
      })

      it("lets an admin schedule an end before the minimum period ends, which the owner can resend but not move within it", async () => {
        const container = getContainer()
        const headers = await createAdminAuthHeaders(container)
        const customerId = `cus_end_minimum_admin_${Date.now()}`
        const store = { headers: await createStoreCustomerHeaders(container, customerId) }
        const subscription = await seedWithUpcomingCycle(container, {
          reference: "SUB-END-MIN-002",
          customer_id: customerId,
          next_renewal_at: inDays(5),
        })
        const minimumEndAt = inDays(60)
        await subscriptions().updateSubscriptions({
          id: subscription.id,
          minimum_end_at: minimumEndAt,
        })
        const plannedEndAt = inDays(30)
        const url = `/store/customers/me/subscriptions/${subscription.id}/schedule-end`

        const response = await api.post(
          `/admin/subscriptions/${subscription.id}/schedule-end`,
          { planned_end_at: plannedEndAt.toISOString() },
          { headers }
        )

        expect(response.status).toEqual(200)
        expect(response.data.subscription).toMatchObject({
          planned_end_at: plannedEndAt.toISOString(),
          minimum_end_at: minimumEndAt.toISOString(),
        })

        const resent = await api.post(url, { planned_end_at: plannedEndAt.toISOString() }, store)

        expect(resent.status).toEqual(200)
        expect(resent.data.subscription).toMatchObject({
          planned_end_at: plannedEndAt.toISOString(),
        })

        const moved = await api
          .post(url, { planned_end_at: inDays(31).toISOString() }, store)
          .catch((error: { response: unknown }) => error.response)

        expect(moved).toMatchObject({
          status: 400,
          data: { message: "The end date can't be before the minimum subscription period ends" },
        })
        expect(
          (await subscriptions().retrieveSubscription(subscription.id)).planned_end_at
        ).toEqual(plannedEndAt)
        expect(await logsOf(subscription.id, ActivityLogEventType.SUBSCRIPTION_END_SCHEDULED))
          .toEqual([expect.objectContaining({ metadata: expect.objectContaining({ source: "admin" }) })])
      })
    })

    describe("renewal guard", () => {
      it("still renews a cycle scheduled before the planned end, even once the end has passed", async () => {
        const container = getContainer()
        const scheduledFor = new Date(Date.now() - 2 * HOUR_MS)
        const subscription = await createSubscriptionSeed(container, {
          reference: "SUB-END-GUARD-001",
          next_renewal_at: scheduledFor,
          skip_next_cycle: true,
        })
        await setPlannedEndDirectly(subscription.id, new Date(Date.now() - HOUR_MS))
        const cycle = await createRenewalCycleSeed(container, {
          subscription_id: subscription.id,
          scheduled_for: scheduledFor,
        })

        await processRenewalCycleWorkflow(container).run({
          input: { renewal_cycle_id: cycle.id, trigger_type: "scheduler" },
        })

        const processed = await renewals().retrieveRenewalCycle(cycle.id)
        expect(processed.status).toEqual(RenewalCycleStatus.SUCCEEDED)
      })

      it("refuses a cycle scheduled on the planned end, without side effects", async () => {
        const container = getContainer()
        const scheduledFor = new Date(Date.now() - HOUR_MS)
        const subscription = await createSubscriptionSeed(container, {
          reference: "SUB-END-GUARD-002",
          next_renewal_at: scheduledFor,
          skip_next_cycle: true,
        })
        await setPlannedEndDirectly(subscription.id, scheduledFor)
        const cycle = await createRenewalCycleSeed(container, {
          subscription_id: subscription.id,
          scheduled_for: scheduledFor,
        })

        await expect(
          processRenewalCycleWorkflow(container).run({
            input: { renewal_cycle_id: cycle.id, trigger_type: "scheduler" },
          })
        ).rejects.toMatchObject({
          message: expect.stringContaining("planned end is effective"),
        })

        const untouched = await renewals().retrieveRenewalCycle(cycle.id)
        expect(untouched.status).toEqual(RenewalCycleStatus.SCHEDULED)
        expect(untouched.attempt_count).toEqual(0)
      })
    })

    describe("ending subscriptions at their planned date", () => {
      it("ends due subscriptions once, keeps paid access, and waits for renewals still due", async () => {
        const container = getContainer()
        const plannedEndAt = new Date(Date.now() - HOUR_MS)
        const paidUntil = inDays(20)

        const active = await createSubscriptionSeed(container, {
          reference: "SUB-END-JOB-001",
          next_renewal_at: paidUntil,
        })
        await setPlannedEndDirectly(active.id, plannedEndAt)

        const paused = await createSubscriptionSeed(container, {
          reference: "SUB-END-JOB-002",
          status: SubscriptionStatus.PAUSED,
          next_renewal_at: new Date(Date.now() - DAY_MS),
        })
        await setPlannedEndDirectly(paused.id, plannedEndAt)

        const waiting = await createSubscriptionSeed(container, {
          reference: "SUB-END-JOB-003",
          next_renewal_at: new Date(Date.now() - 2 * HOUR_MS),
        })
        await setPlannedEndDirectly(waiting.id, plannedEndAt)
        await createRenewalCycleSeed(container, {
          subscription_id: waiting.id,
          scheduled_for: waiting.next_renewal_at!,
        })

        const future = await createSubscriptionSeed(container, {
          reference: "SUB-END-JOB-004",
        })
        await setPlannedEndDirectly(future.id, inDays(2))

        const first = await endDuePlannedSubscriptions(container)

        expect(first.ended).toEqual(expect.arrayContaining([active.id, paused.id]))
        expect(first.skipped).toEqual(
          expect.arrayContaining([
            { id: waiting.id, reason: "a renewal scheduled before the planned end is still due" },
          ])
        )
        expect([...first.ended, ...first.skipped.map(({ id }) => id)]).not.toContain(future.id)
        expect(first.failed).toEqual([])

        const endedActive = await subscriptions().retrieveSubscription(active.id)
        expect(endedActive).toMatchObject({
          status: SubscriptionStatus.CANCELLED,
          next_renewal_at: null,
          cancel_effective_at: paidUntil,
          metadata: { cancel_context: expect.objectContaining({ reason: "planned_end" }) },
        })

        const endedPaused = await subscriptions().retrieveSubscription(paused.id)
        expect(endedPaused.status).toEqual(SubscriptionStatus.CANCELLED)
        expect(endedPaused.cancel_effective_at!.getTime()).toBeGreaterThan(plannedEndAt.getTime())

        expect((await subscriptions().retrieveSubscription(waiting.id)).status).toEqual(
          SubscriptionStatus.ACTIVE
        )
        expect((await subscriptions().retrieveSubscription(future.id)).status).toEqual(
          SubscriptionStatus.ACTIVE
        )

        const second = await endDuePlannedSubscriptions(container)
        expect(second.ended).not.toContain(active.id)
        expect(await logsOf(active.id, ActivityLogEventType.SUBSCRIPTION_ENDED)).toHaveLength(1)
      })
    })
  },
})

jest.setTimeout(60 * 1000)
