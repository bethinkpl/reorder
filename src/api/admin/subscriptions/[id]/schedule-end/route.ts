import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { PostAdminScheduleSubscriptionEndSchemaType } from "../../validators"
import { getAdminSubscriptionDetailResponse } from "../../utils"
import { scheduleSubscriptionEndWorkflow } from "../../../../../workflows"

export const POST = async (
  req: AuthenticatedMedusaRequest<PostAdminScheduleSubscriptionEndSchemaType>,
  res: MedusaResponse
) => {
  await scheduleSubscriptionEndWorkflow(req.scope).run({
    input: {
      id: req.params.id,
      planned_end_at: req.validatedBody.planned_end_at,
      reason: req.validatedBody.reason,
      triggered_by: req.auth_context.actor_id,
      source: "admin",
    },
  })

  const response = await getAdminSubscriptionDetailResponse(
    req.scope,
    req.params.id
  )

  res.status(200).json(response)
}
