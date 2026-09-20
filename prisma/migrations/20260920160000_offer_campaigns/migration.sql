-- Global allow-list: a variant must be enabled here before any campaign can sell it for $1.
CREATE TABLE "OfferProductPolicy" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "shopifyProductId" TEXT NOT NULL,
  "shopifyVariantId" TEXT NOT NULL,
  "productHandle" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "variantTitle" TEXT NOT NULL,
  "imageUrl" TEXT,
  "price" REAL NOT NULL,
  "inventory" INTEGER NOT NULL,
  "oneDollarEligible" BOOLEAN NOT NULL DEFAULT false,
  "minimumAllowedPrice" REAL NOT NULL DEFAULT 1,
  "reason" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "OfferCampaign" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "startsAt" DATETIME NOT NULL,
  "endsAt" DATETIME NOT NULL,
  "fixedPrice" REAL NOT NULL DEFAULT 1,
  "maxFixedQuantity" INTEGER NOT NULL DEFAULT 1,
  "discountPercent" INTEGER NOT NULL DEFAULT 20,
  "customerTag" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "OfferCampaignProduct" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "campaignId" TEXT NOT NULL,
  "policyId" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OfferCampaignProduct_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "OfferCampaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OfferCampaignProduct_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "OfferProductPolicy" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

ALTER TABLE "LiveSession" ADD COLUMN "offerCampaignId" TEXT REFERENCES "OfferCampaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "OfferProductPolicy_shop_shopifyVariantId_key" ON "OfferProductPolicy"("shop", "shopifyVariantId");
CREATE INDEX "OfferProductPolicy_shop_oneDollarEligible_idx" ON "OfferProductPolicy"("shop", "oneDollarEligible");
CREATE INDEX "OfferCampaign_shop_type_enabled_idx" ON "OfferCampaign"("shop", "type", "enabled");
CREATE INDEX "OfferCampaign_shop_startsAt_endsAt_idx" ON "OfferCampaign"("shop", "startsAt", "endsAt");
CREATE UNIQUE INDEX "OfferCampaignProduct_campaignId_policyId_key" ON "OfferCampaignProduct"("campaignId", "policyId");
CREATE INDEX "OfferCampaignProduct_campaignId_position_idx" ON "OfferCampaignProduct"("campaignId", "position");
