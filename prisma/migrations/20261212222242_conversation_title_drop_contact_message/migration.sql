/*
  Warnings:

  - You are about to drop the `contact_message` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "contact_message" DROP CONSTRAINT "contact_message_person_id_fkey";

-- AlterTable
ALTER TABLE "conversation" ADD COLUMN     "title" TEXT;

-- DropTable
DROP TABLE "contact_message";
