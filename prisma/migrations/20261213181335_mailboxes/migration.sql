-- CreateEnum
CREATE TYPE "MailboxKind" AS ENUM ('SHARED', 'PERSONAL', 'AUTOMATED');

-- CreateTable
CREATE TABLE "mailbox" (
    "id" TEXT NOT NULL,
    "site_key" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" "MailboxKind" NOT NULL DEFAULT 'SHARED',
    "name" TEXT NOT NULL,
    "owner_id" TEXT,
    "signature" TEXT NOT NULL DEFAULT '',
    "notify_email" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mailbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_site_key_key_key" ON "mailbox"("site_key", "key");

-- AddForeignKey
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "person"("id") ON DELETE SET NULL ON UPDATE CASCADE;
