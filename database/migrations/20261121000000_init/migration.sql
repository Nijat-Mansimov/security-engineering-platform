-- CreateTable
CREATE TABLE "system_checks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" VARCHAR(64) NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "correlation_id" VARCHAR(128),
    "details" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "system_checks_kind_created_at_idx" ON "system_checks"("kind", "created_at");

-- The runtime role must never read or rewrite migration history. Default
-- privileges (infrastructure/docker/postgres/init) grant DML on every table the
-- migrator creates, so revoke it explicitly for Prisma's bookkeeping table.
-- Guarded so the migration also applies to shadow databases (prisma migrate
-- dev/diff), which have neither the role grants nor _prisma_migrations.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app')
       AND to_regclass('public._prisma_migrations') IS NOT NULL THEN
        REVOKE ALL ON TABLE "_prisma_migrations" FROM sep_app;
    END IF;
END
$$;
