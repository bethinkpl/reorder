import { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { endDuePlannedSubscriptions } from "../workflows/utils/end-due-planned-subscriptions"

const JOB_NAME = "process-planned-subscription-ends"
const JOB_LOCK_KEY = "jobs:process-planned-subscription-ends"

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function isLockTimeout(message: string) {
  const lowered = message.toLowerCase()

  return lowered.includes("timed-out acquiring lock") || lowered.includes("timeout")
}

export default async function processPlannedSubscriptionEndsJob(
  container: MedusaContainer
) {
  const logger = container.resolve("logger")
  const locking = container.resolve(Modules.LOCKING)
  const startedAt = Date.now()

  try {
    await locking.execute(
      JOB_LOCK_KEY,
      async () => {
        const result = await endDuePlannedSubscriptions(container)

        logger.info(
          `[${JOB_NAME}] scanned ${result.scanned} subscription(s) past their planned end, ended ${result.ended.length}, skipped ${result.skipped.length}, failed ${result.failed.length} in ${Date.now() - startedAt}ms`
        )

        if (result.failed.length > 0) {
          logger.warn(
            JSON.stringify({
              event: `${JOB_NAME}.failed`,
              job_name: JOB_NAME,
              alertable: true,
              failed: result.failed,
            })
          )
        }
      },
      {
        timeout: 1,
      }
    )
  } catch (error) {
    const message = getErrorMessage(error)

    if (isLockTimeout(message)) {
      logger.warn(`[${JOB_NAME}] did not complete: ${message}`)
    } else {
      logger.error(`[${JOB_NAME}] did not complete: ${message}`)
    }
  }
}

export const config = {
  name: JOB_NAME,
  schedule: "0 * * * *",
}
