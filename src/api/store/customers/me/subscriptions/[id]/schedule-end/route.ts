import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { PostStoreScheduleSubscriptionEndSchemaType } from "../../validators"
import { scheduleSubscriptionEndWorkflow } from "../../../../../../../workflows"
import {
  getOwnedSubscriptionForAction,
  getStoreSubscriptionDetailResponse,
  requireStoreCustomer,
  respondChargeInFlight,
  sendStoreJson,
} from "../../utils"

export const POST = async (
  req: AuthenticatedMedusaRequest<PostStoreScheduleSubscriptionEndSchemaType>,
  res: MedusaResponse
) => {
  await getOwnedSubscriptionForAction(req, req.params.id)

  try {
    await scheduleSubscriptionEndWorkflow(req.scope).run({
      input: {
        id: req.params.id,
        planned_end_at: req.validatedBody.planned_end_at,
        reason: req.validatedBody.reason,
        triggered_by: req.auth_context.actor_id,
        source: "store",
      },
    })
  } catch (error) {
    return respondChargeInFlight(res, error)
  }

  const customerId = await requireStoreCustomer(req)
  const response = await getStoreSubscriptionDetailResponse(req.scope, {
    customer_id: customerId,
    subscription_id: req.params.id,
  })

  return sendStoreJson(res, response)
}
