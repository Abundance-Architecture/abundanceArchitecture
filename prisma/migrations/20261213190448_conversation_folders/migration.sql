-- CreateEnum
CREATE TYPE "ConversationFolder" AS ENUM ('INBOX', 'UNROUTED', 'SPAM');

-- CreateEnum
CREATE TYPE "SenderRuleKind" AS ENUM ('ALLOW', 'BLOCK');

-- AlterTable
ALTER TABLE "conversation" ADD COLUMN     "folder" "ConversationFolder" NOT NULL DEFAULT 'INBOX',
ADD COLUMN     "recipient" TEXT,
ADD COLUMN     "screening" JSONB;

-- CreateTable
CREATE TABLE "sender_rule" (
    "id" TEXT NOT NULL,
    "site_key" TEXT NOT NULL,
    "kind" "SenderRuleKind" NOT NULL,
    "pattern" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT,

    CONSTRAINT "sender_rule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sender_rule_site_key_pattern_key" ON "sender_rule"("site_key", "pattern");

-- CreateIndex
CREATE INDEX "conversation_folder_last_message_at_idx" ON "conversation"("folder", "last_message_at");
