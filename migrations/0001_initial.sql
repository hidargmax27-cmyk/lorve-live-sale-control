-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" DATETIME,
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" DATETIME
);

-- CreateTable
CREATE TABLE "Host" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "defaultDiscountPercent" INTEGER NOT NULL DEFAULT 20,
    "defaultPriceCap" REAL NOT NULL DEFAULT 150,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LiveSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "startsAt" DATETIME NOT NULL,
    "endsAt" DATETIME NOT NULL,
    "durationHours" INTEGER NOT NULL DEFAULT 8,
    "rotationMinutes" INTEGER NOT NULL DEFAULT 60,
    "batchSize" INTEGER NOT NULL DEFAULT 5,
    "selectionMode" TEXT NOT NULL DEFAULT 'HYBRID',
    "discountPercent" INTEGER NOT NULL DEFAULT 20,
    "priceCap" REAL NOT NULL DEFAULT 150,
    "minInventory" INTEGER NOT NULL DEFAULT 1,
    "maxHighPriceShare" REAL NOT NULL DEFAULT 0.2,
    "currentRotation" INTEGER NOT NULL DEFAULT 0,
    "lastRotatedAt" DATETIME,
    "shopifyDiscountId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LiveSession_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "Host" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LiveProduct" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "shopifyProductId" TEXT NOT NULL,
    "shopifyVariantId" TEXT NOT NULL,
    "productHandle" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "variantTitle" TEXT NOT NULL,
    "imageUrl" TEXT,
    "price" REAL NOT NULL,
    "salePrice" REAL NOT NULL,
    "inventory" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "score" REAL NOT NULL DEFAULT 0,
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LiveProduct_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RotationLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "rotationNumber" INTEGER NOT NULL,
    "selectedVariantIds" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RotationLog_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Host_name_key" ON "Host"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Host_slug_key" ON "Host"("slug");

-- CreateIndex
CREATE INDEX "LiveSession_shop_status_idx" ON "LiveSession"("shop", "status");

-- CreateIndex
CREATE INDEX "LiveSession_startsAt_endsAt_idx" ON "LiveSession"("startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "LiveProduct_sessionId_active_position_idx" ON "LiveProduct"("sessionId", "active", "position");

-- CreateIndex
CREATE INDEX "LiveProduct_shopifyVariantId_idx" ON "LiveProduct"("shopifyVariantId");

-- CreateIndex
CREATE UNIQUE INDEX "LiveProduct_sessionId_shopifyVariantId_key" ON "LiveProduct"("sessionId", "shopifyVariantId");

-- CreateIndex
CREATE INDEX "RotationLog_sessionId_createdAt_idx" ON "RotationLog"("sessionId", "createdAt");
