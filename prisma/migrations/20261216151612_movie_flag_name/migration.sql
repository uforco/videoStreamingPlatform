/*
  Warnings:

  - You are about to drop the column `description` on the `Video` table. All the data in the column will be lost.
  - You are about to drop the column `originalName` on the `Video` table. All the data in the column will be lost.
  - You are about to drop the column `storagePath` on the `Video` table. All the data in the column will be lost.
  - You are about to drop the column `thumbnail` on the `Video` table. All the data in the column will be lost.
  - You are about to drop the column `title` on the `Video` table. All the data in the column will be lost.
  - A unique constraint covering the columns `[flagName]` on the table `Movie` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `flagName` to the `Movie` table without a default value. This is not possible if the table is not empty.
  - Added the required column `rootPath` to the `Movie` table without a default value. This is not possible if the table is not empty.
  - Added the required column `storagePath` to the `Movie` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "Movie" ADD COLUMN     "description" TEXT,
ADD COLUMN     "flagName" TEXT NOT NULL,
ADD COLUMN     "rootPath" TEXT NOT NULL,
ADD COLUMN     "storagePath" TEXT NOT NULL,
ADD COLUMN     "thumbnail" TEXT;

-- AlterTable
ALTER TABLE "Video" DROP COLUMN "description",
DROP COLUMN "originalName",
DROP COLUMN "storagePath",
DROP COLUMN "thumbnail",
DROP COLUMN "title",
ADD COLUMN     "chepterNumber" INTEGER,
ADD COLUMN     "chepterThumbnail" TEXT,
ADD COLUMN     "chepterTitle" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Movie_flagName_key" ON "Movie"("flagName");

-- CreateIndex
CREATE INDEX "idx_movie_name" ON "Movie"("flagName");
