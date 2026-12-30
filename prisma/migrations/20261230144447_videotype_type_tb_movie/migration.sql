/*
  Warnings:

  - Added the required column `videotype` to the `Movie` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "Videotype" AS ENUM ('SINGLE', 'SERIES');

-- AlterTable
ALTER TABLE "Movie" ADD COLUMN     "videotype" "Videotype" NOT NULL;
