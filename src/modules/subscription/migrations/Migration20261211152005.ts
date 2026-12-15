import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261211152005 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "subscription" add column if not exists "planned_end_at" timestamptz null;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_subscription_planned_end_at" ON "subscription" ("planned_end_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_subscription_planned_end_at";`);
    this.addSql(`alter table if exists "subscription" drop column if exists "planned_end_at";`);
  }

}
