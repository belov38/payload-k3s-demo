import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_factorio_servers_desired_state" AS ENUM('running', 'stopped');
  CREATE TABLE "factorio_servers" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"game_password" varchar,
  	"space_age" boolean DEFAULT false,
  	"desired_state" "enum_factorio_servers_desired_state" DEFAULT 'running' NOT NULL,
  	"port" numeric,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "factorio_servers_id" integer;
  CREATE UNIQUE INDEX "factorio_servers_port_idx" ON "factorio_servers" USING btree ("port");
  CREATE INDEX "factorio_servers_updated_at_idx" ON "factorio_servers" USING btree ("updated_at");
  CREATE INDEX "factorio_servers_created_at_idx" ON "factorio_servers" USING btree ("created_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_factorio_servers_fk" FOREIGN KEY ("factorio_servers_id") REFERENCES "public"."factorio_servers"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_factorio_servers_id_idx" ON "payload_locked_documents_rels" USING btree ("factorio_servers_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "factorio_servers" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "factorio_servers" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_factorio_servers_fk";
  
  DROP INDEX "payload_locked_documents_rels_factorio_servers_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "factorio_servers_id";
  DROP TYPE "public"."enum_factorio_servers_desired_state";`)
}
