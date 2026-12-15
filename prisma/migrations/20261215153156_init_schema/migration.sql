/*
  Warnings:

  - You are about to drop the `Category` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "Video" DROP CONSTRAINT "Video_categoryId_fkey";

-- AlterTable
ALTER TABLE "Video" ALTER COLUMN "status" SET DEFAULT 'PENDING';

-- DropTable
DROP TABLE "Category";

-- CreateTable
CREATE TABLE "MoveName" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoveName_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MoveName_id_key" ON "MoveName"("id");

-- CreateIndex
CREATE UNIQUE INDEX "MoveName_name_key" ON "MoveName"("name");

-- AddForeignKey
ALTER TABLE "Video" ADD CONSTRAINT "Video_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "MoveName"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
