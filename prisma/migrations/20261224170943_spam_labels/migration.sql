-- CreateEnum
CREATE TYPE "SpamLabelKind" AS ENUM ('LEGIT', 'SPAM');

-- CreateTable
CREATE TABLE "spam_label" (
    "id" TEXT NOT NULL,
    "site_key" TEXT NOT NULL,
    "conversation_id" TEXT,
    "label" "SpamLabelKind" NOT NULL,
    "features" JSONB NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spam_label_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "spam_label_site_key_created_at_idx" ON "spam_label"("site_key", "created_at");

-- AddForeignKey
ALTER TABLE "spam_label" ADD CONSTRAINT "spam_label_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
