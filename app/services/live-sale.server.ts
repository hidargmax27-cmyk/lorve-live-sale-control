/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from "../db.server";
import type { CatalogVariant } from "./catalog.server";
import { buildSelection } from "./selection.server";

const HOSTS = ["Tyra", "Momo", "Iris", "Sage"];

export async function ensureHosts() {
  await Promise.all(
    HOSTS.map((name) =>
      prisma.host.upsert({
        where: { name },
        update: {},
        create: { name, slug: name.toLowerCase() },
      }),
    ),
  );
  return prisma.host.findMany({ where: { active: true }, orderBy: { name: "asc" } });
}

export async function createLiveSession(input: {
  shop: string;
  hostId: string;
  startsAt: Date;
  durationHours: number;
  rotationMinutes: number;
  batchSize: number;
  discountPercent: number;
  priceCap: number;
  minInventory: number;
  tierOnePrice: number;
  tierOneSeconds: number;
  tierTwoPrice: number;
  tierTwoSeconds: number;
  offerCampaignId?: string;
  selectedIds: string[];
  catalog: CatalogVariant[];
}) {
  const host = await prisma.host.findUniqueOrThrow({ where: { id: input.hostId } });
  const offerCampaign = input.offerCampaignId
    ? await prisma.offerCampaign.findFirst({
        where: {
          id: input.offerCampaignId, shop: input.shop, type: "LIVE_VISITOR", enabled: true,
          startsAt: { lte: input.startsAt }, endsAt: { gt: input.startsAt },
        },
        include: { products: { include: { policy: true } } },
      })
    : null;
  if (input.offerCampaignId && !offerCampaign) {
    throw new Error("所选 LIVE_VISITOR 活动未启用、已过期或不属于当前店铺。");
  }
  const offerVariantIds = new Set(offerCampaign?.products.map((item) => item.policy.shopifyVariantId) ?? []);
  const endsAt = new Date(input.startsAt.getTime() + input.durationHours * 60 * 60 * 1000);
  const selected = buildSelection(input.catalog, input.selectedIds, {
    batchSize: input.batchSize,
    priceCap: input.priceCap,
    minInventory: input.minInventory,
    discountPercent: input.discountPercent,
    maxHighPriceShare: 0.2,
  });
  if (selected.length < input.batchSize) {
    throw new Error(`只有 ${selected.length} 个 SKU 符合规则，少于本批要求的 ${input.batchSize} 个；请补库存或调整价格上限。`);
  }

  return prisma.liveSession.create({
    data: {
      shop: input.shop,
      title: `${host.name} LIVE SALE`,
      hostId: host.id,
      status: input.startsAt <= new Date() ? "LIVE" : "SCHEDULED",
      startsAt: input.startsAt,
      endsAt,
      durationHours: input.durationHours,
      rotationMinutes: input.rotationMinutes,
      batchSize: input.batchSize,
      discountPercent: input.discountPercent,
      priceCap: input.priceCap,
      minInventory: input.minInventory,
      tierOnePrice: input.tierOnePrice,
      tierOneSeconds: input.tierOneSeconds,
      tierTwoPrice: input.tierTwoPrice,
      tierTwoSeconds: input.tierTwoSeconds,
      offerCampaignId: offerCampaign?.id,
      products: {
        create: selected.map((item, position) => ({
          shopifyProductId: item.productId,
          shopifyVariantId: item.variantId,
          productHandle: item.productHandle,
          sku: item.sku,
          title: item.productTitle,
          variantTitle: item.variantTitle,
          imageUrl: item.imageUrl,
          price: item.price,
          salePrice: item.salePrice,
          inventory: item.inventory,
          position,
          source: item.source,
          locked: item.locked,
          score: item.score,
          reason: item.reason,
          offerEligible: offerVariantIds.has(item.variantId),
        })),
      },
      rotations: {
        create: {
          rotationNumber: 0,
          selectedVariantIds: JSON.stringify(selected.map((item) => item.variantId)),
          trigger: "DASHBOARD_CREATE",
        },
      },
    },
    include: { host: true, products: { orderBy: { position: "asc" } } },
  });
}

type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

export async function publishLiveSession(admin: AdminClient, session: any) {
  const response = await admin.graphql(`#graphql
    mutation PublishLiveSale($handle: MetaobjectHandleInput!, $metaobject: MetaobjectUpsertInput!) {
      metaobjectUpsert(handle: $handle, metaobject: $metaobject) {
        metaobject { id handle }
        userErrors { field message code }
      }
    }
  `, {
    variables: {
      handle: { type: "$app:live_session", handle: "current-live-sale" },
      metaobject: {
        fields: [
          { key: "title", value: session.title },
          { key: "host_name", value: session.host.name },
          { key: "status", value: session.status },
          { key: "starts_at", value: session.startsAt.toISOString() },
          { key: "ends_at", value: session.endsAt.toISOString() },
          { key: "rotation_minutes", value: String(session.rotationMinutes) },
          { key: "products", value: JSON.stringify([...new Set(session.products.map((item: any) => item.shopifyProductId))]) },
          { key: "product_config", value: JSON.stringify(session.products.map((item: any) => ({ productId: item.shopifyProductId, variantId: item.shopifyVariantId, salePrice: item.salePrice, originalPrice: item.price, sku: item.sku, position: item.position, offerEligible: item.offerEligible, tierOnePrice: session.tierOnePrice, tierOneSeconds: session.tierOneSeconds, tierTwoPrice: session.tierTwoPrice, tierTwoSeconds: session.tierTwoSeconds }))) },
        ],
      },
    },
  });
  const payload = (await response.json()) as any;
  const errors = payload.data?.metaobjectUpsert?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((e: any) => e.message).join("; "));
  return payload.data.metaobjectUpsert.metaobject;
}

export async function rotateLiveSession(sessionId: string, catalog: CatalogVariant[], trigger = "SCHEDULED_ROTATION") {
  const session = await prisma.liveSession.findUniqueOrThrow({ where: { id: sessionId }, include: { products: true, host: true } });
  const lockedIds = session.products.filter((item) => item.locked).map((item) => item.shopifyVariantId);
  const selected = buildSelection(catalog, lockedIds, {
    batchSize: session.batchSize,
    priceCap: session.priceCap,
    minInventory: session.minInventory,
    discountPercent: session.discountPercent,
    maxHighPriceShare: session.maxHighPriceShare,
  }, session.currentRotation + 1);
  const nextRotation = session.currentRotation + 1;
  await prisma.$transaction([
    prisma.liveProduct.updateMany({ where: { sessionId }, data: { active: false } }),
    ...selected.map((item, position) =>
      prisma.liveProduct.upsert({
        where: { sessionId_shopifyVariantId: { sessionId, shopifyVariantId: item.variantId } },
        update: { active: true, position, inventory: item.inventory, price: item.price, salePrice: item.salePrice, score: item.score, reason: item.reason },
        create: { sessionId, shopifyProductId: item.productId, shopifyVariantId: item.variantId, productHandle: item.productHandle, sku: item.sku, title: item.productTitle, variantTitle: item.variantTitle, imageUrl: item.imageUrl, price: item.price, salePrice: item.salePrice, inventory: item.inventory, position, source: item.source, locked: item.locked, score: item.score, reason: item.reason },
      }),
    ),
    prisma.liveSession.update({ where: { id: sessionId }, data: { currentRotation: nextRotation, lastRotatedAt: new Date() } }),
    prisma.rotationLog.create({ data: { sessionId, rotationNumber: nextRotation, selectedVariantIds: JSON.stringify(selected.map((item) => item.variantId)), trigger } }),
  ]);
  return prisma.liveSession.findUniqueOrThrow({ where: { id: sessionId }, include: { host: true, products: { where: { active: true }, orderBy: { position: "asc" } } } });
}
