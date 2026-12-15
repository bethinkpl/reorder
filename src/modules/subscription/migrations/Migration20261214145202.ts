import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261214145202 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "subscription" add column if not exists "minimum_end_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "subscription" drop column if exists "minimum_end_at";`);
  }

}
