ALTER TABLE "VisitorOffer" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'PENDING';
ALTER TABLE "VisitorOffer" ADD COLUMN "failureCode" TEXT;
ALTER TABLE "VisitorOffer" ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "VisitorOffer" ADD COLUMN "activatedAt" DATETIME;
ALTER TABLE "VisitorOffer" ADD COLUMN "updatedAt" DATETIME;

-- Offers created before status tracking were complete by construction.
UPDATE "VisitorOffer"
SET "status" = CASE
  WHEN "tierOneDiscountId" <> '' AND "tierTwoDiscountId" <> '' THEN 'ACTIVE'
  ELSE 'FAILED'
END,
"activatedAt" = CASE
  WHEN "tierOneDiscountId" <> '' AND "tierTwoDiscountId" <> '' THEN "createdAt"
  ELSE NULL
END,
"updatedAt" = "createdAt";

CREATE TABLE "OrderAttribution" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "shopifyOrderId" TEXT NOT NULL,
  "visitorOfferId" TEXT,
  "liveSessionId" TEXT,
  "offerCampaignId" TEXT,
  "attributionType" TEXT NOT NULL,
  "discountCodeHash" TEXT,
  "orderCreatedAt" DATETIME NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderAttribution_visitorOfferId_fkey" FOREIGN KEY ("visitorOfferId") REFERENCES "VisitorOffer" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "StorefrontEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "visitorOfferId" TEXT,
  "liveSessionId" TEXT,
  "visitorKeyHash" TEXT,
  "eventType" TEXT NOT NULL,
  "eventKey" TEXT,
  "payloadJson" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StorefrontEvent_visitorOfferId_fkey" FOREIGN KEY ("visitorOfferId") REFERENCES "VisitorOffer" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "OrderAttribution_shop_shopifyOrderId_key" ON "OrderAttribution"("shop", "shopifyOrderId");
CREATE INDEX "OrderAttribution_visitorOfferId_createdAt_idx" ON "OrderAttribution"("visitorOfferId", "createdAt");
CREATE INDEX "OrderAttribution_shop_orderCreatedAt_idx" ON "OrderAttribution"("shop", "orderCreatedAt");
CREATE UNIQUE INDEX "StorefrontEvent_shop_eventKey_key" ON "StorefrontEvent"("shop", "eventKey");
CREATE INDEX "StorefrontEvent_shop_eventType_createdAt_idx" ON "StorefrontEvent"("shop", "eventType", "createdAt");
CREATE INDEX "StorefrontEvent_visitorOfferId_createdAt_idx" ON "StorefrontEvent"("visitorOfferId", "createdAt");
