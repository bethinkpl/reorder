import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261211152004 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "subscription_log" drop constraint if exists "subscription_log_event_type_check";`);

    this.addSql(`alter table if exists "subscription_log" add constraint "subscription_log_event_type_check" check("event_type" in ('subscription.paused', 'subscription.resumed', 'subscription.canceled', 'subscription.plan_change_scheduled', 'subscription.shipping_address_updated', 'subscription.next_delivery_skipped', 'subscription.end_scheduled', 'subscription.end_cleared', 'subscription.ended', 'renewal.cycle_created', 'renewal.approval_approved', 'renewal.approval_rejected', 'renewal.force_requested', 'renewal.succeeded', 'renewal.failed', 'dunning.started', 'dunning.retry_executed', 'dunning.recovered', 'dunning.unrecovered', 'dunning.retry_schedule_updated', 'cancellation.case_started', 'cancellation.offer_applied', 'cancellation.reason_updated', 'cancellation.finalized'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "subscription_log" drop constraint if exists "subscription_log_event_type_check";`);

    this.addSql(`alter table if exists "subscription_log" add constraint "subscription_log_event_type_check" check("event_type" in ('subscription.paused', 'subscription.resumed', 'subscription.canceled', 'subscription.plan_change_scheduled', 'subscription.shipping_address_updated', 'subscription.next_delivery_skipped', 'renewal.cycle_created', 'renewal.approval_approved', 'renewal.approval_rejected', 'renewal.force_requested', 'renewal.succeeded', 'renewal.failed', 'dunning.started', 'dunning.retry_executed', 'dunning.recovered', 'dunning.unrecovered', 'dunning.retry_schedule_updated', 'cancellation.case_started', 'cancellation.offer_applied', 'cancellation.reason_updated', 'cancellation.finalized'));`);
  }

}
