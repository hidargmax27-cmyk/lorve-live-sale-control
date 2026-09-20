ALTER TABLE "LiveSession" ADD COLUMN "tierOnePrice" REAL NOT NULL DEFAULT 1;
ALTER TABLE "LiveSession" ADD COLUMN "tierOneSeconds" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "LiveSession" ADD COLUMN "tierTwoPrice" REAL NOT NULL DEFAULT 2;
ALTER TABLE "LiveSession" ADD COLUMN "tierTwoSeconds" INTEGER NOT NULL DEFAULT 300;
ALTER TABLE "LiveProduct" ADD COLUMN "offerEligible" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "VisitorOffer" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "liveSessionId" TEXT NOT NULL,
  "visitorKeyHash" TEXT NOT NULL,
  "ipHash" TEXT,
  "tierOneCode" TEXT NOT NULL,
  "tierOneDiscountId" TEXT NOT NULL,
  "tierOneEndsAt" DATETIME NOT NULL,
  "tierTwoCode" TEXT NOT NULL,
  "tierTwoDiscountId" TEXT NOT NULL,
  "tierTwoEndsAt" DATETIME NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VisitorOffer_liveSessionId_fkey" FOREIGN KEY ("liveSessionId") REFERENCES "LiveSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "VisitorOffer_shop_liveSessionId_visitorKeyHash_key" ON "VisitorOffer"("shop", "liveSessionId", "visitorKeyHash");
CREATE INDEX "VisitorOffer_liveSessionId_createdAt_idx" ON "VisitorOffer"("liveSessionId", "createdAt");
CREATE INDEX "VisitorOffer_shop_ipHash_idx" ON "VisitorOffer"("shop", "ipHash");
