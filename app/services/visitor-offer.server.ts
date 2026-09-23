/* eslint-disable @typescript-eslint/no-explicit-any */
import { env } from "cloudflare:workers";
import prisma from "../db.server";

type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

export class OfferServiceError extends Error {
  constructor(public code: string, public status = 503, public retryAfter = 2) {
    super(code);
    this.name = "OfferServiceError";
  }
}

function logOffer(event: string, details: Record<string, unknown>) {
  console.info(JSON.stringify({ scope: "visitor_offer", event, ...details }));
}

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function offerCode(tier: number) {
  return `LORVE${tier}-${crypto.randomUUID().replaceAll("-", "").slice(0, 18).toUpperCase()}`;
}

async function createTierDiscount(admin: AdminClient, input: {
  title: string;
  code: string;
  startsAt: Date;
  endsAt: Date;
  fixedPriceVariantIds: string[];
  percentageVariantIds: string[];
  discountPercent: number;
  fixedPrice: number;
  maxFixedQuantity: number;
  hostName: string;
}) {
  if (!env.SHOPIFY_DISCOUNT_FUNCTION_ID) throw new Error("SHOPIFY_DISCOUNT_FUNCTION_ID is missing");
  const response = await admin.graphql(`#graphql
    mutation CreateVisitorOffer($codeAppDiscount: DiscountCodeAppInput!) {
      discountCodeAppCreate(codeAppDiscount: $codeAppDiscount) {
        codeAppDiscount { discountId title status codes(first: 1) { nodes { code } } }
        userErrors { field message code }
      }
    }
  `, { variables: { codeAppDiscount: {
    code: input.code,
    title: input.title,
    functionId: env.SHOPIFY_DISCOUNT_FUNCTION_ID,
    appliesOncePerCustomer: false,
    usageLimit: 1,
    startsAt: input.startsAt.toISOString(),
    endsAt: input.endsAt.toISOString(),
    discountClasses: ["PRODUCT"],
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
    metafields: [{ namespace: "$app", key: "live_sale_config", type: "json", value: JSON.stringify({
      fixedPriceVariantIds: input.fixedPriceVariantIds,
      percentageVariantIds: input.percentageVariantIds,
      discountPercent: input.discountPercent,
      fixedPrice: input.fixedPrice,
      maxQuantity: input.maxFixedQuantity,
      message: `LORVE LIVE $${input.fixedPrice}`,
      percentageMessage: `${input.hostName} LIVE SALE`,
    }) }],
  } } });
  const payload = await response.json() as any;
  const result = payload.data?.discountCodeAppCreate;
  const errors = result?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((item: any) => item.message).join("; "));
  return result.codeAppDiscount.discountId as string;
}

async function deactivateCodeDiscount(admin: AdminClient, discountId: string) {
  if (!discountId) return;
  const response = await admin.graphql(`#graphql
    mutation DeactivateVisitorOffer($id: ID!) {
      discountCodeDeactivate(id: $id) { userErrors { message } }
    }
  `, { variables: { id: discountId } });
  const payload = await response.json() as any;
  const errors = payload.data?.discountCodeDeactivate?.userErrors ?? payload.errors ?? [];
  const unexpected = errors.filter((item: any) => !/inactive|expired|not found/i.test(item.message));
  if (unexpected.length) throw new Error(unexpected.map((item: any) => item.message).join("; "));
}

async function findReadyOffer(shop: string, liveSessionId: string, visitorKeyHash: string) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const offer = await prisma.visitorOffer.findUnique({
      where: { shop_liveSessionId_visitorKeyHash: { shop, liveSessionId, visitorKeyHash } },
    });
    if (offer?.status === "ACTIVE" && offer.tierOneDiscountId && offer.tierTwoDiscountId) return offer;
    if (offer?.status === "FAILED") return null;
    if (attempt < 3) await wait(125 * (attempt + 1));
  }
  return null;
}

async function recordStartEvent(input: { shop: string; sessionId: string; visitorKeyHash: string }) {
  const since = new Date(Date.now() - 60_000);
  const recent = await prisma.storefrontEvent.count({
    where: { shop: input.shop, visitorKeyHash: input.visitorKeyHash, eventType: "OFFER_START", createdAt: { gte: since } },
  });
  if (recent >= 8) throw new OfferServiceError("OFFER_RATE_LIMITED", 429, 10);
  await prisma.storefrontEvent.create({ data: {
    shop: input.shop,
    liveSessionId: input.sessionId,
    visitorKeyHash: input.visitorKeyHash,
    eventType: "OFFER_START",
  } });
}

export async function cleanupExpiredVisitorOffers(admin: AdminClient, shop: string, limit = 50) {
  const expired = await prisma.visitorOffer.findMany({
    where: { shop, status: { in: ["ACTIVE", "PENDING"] }, tierTwoEndsAt: { lte: new Date() } },
    take: limit,
  });
  for (const offer of expired) {
    const ids = [...new Set([offer.tierOneDiscountId, offer.tierTwoDiscountId].filter(Boolean))];
    for (const id of ids) await deactivateCodeDiscount(admin, id).catch((error) => {
      logOffer("cleanup_failed", { offerId: offer.id, error: error instanceof Error ? error.message : "UNKNOWN" });
    });
    await prisma.visitorOffer.update({ where: { id: offer.id }, data: { status: "EXPIRED" } });
  }
  return expired.length;
}

export async function getOrCreateVisitorOffer(admin: AdminClient, input: {
  shop: string;
  session: any;
  deviceId: string;
  ip: string;
  userAgent: string;
}) {
  const visitorKeyHash = await sha256(`${input.shop}|${input.deviceId}|${input.userAgent.slice(0, 160)}`);
  const ipHash = input.ip ? await sha256(`${input.shop}|${input.ip}`) : null;
  await recordStartEvent({ shop: input.shop, sessionId: input.session.id, visitorKeyHash });
  const existing = await prisma.visitorOffer.findUnique({
    where: { shop_liveSessionId_visitorKeyHash: { shop: input.shop, liveSessionId: input.session.id, visitorKeyHash } },
  });
  if (existing) {
    if (existing.status === "ACTIVE" && existing.tierOneDiscountId && existing.tierTwoDiscountId) return existing;
    if (existing.status === "PENDING" && Date.now() - existing.updatedAt.getTime() < 30_000) {
      const ready = await findReadyOffer(input.shop, input.session.id, visitorKeyHash);
      if (ready) return ready;
      throw new OfferServiceError("OFFER_PENDING", 409, 1);
    }
    await prisma.visitorOffer.updateMany({
      where: { id: existing.id, status: existing.status },
      data: { status: "FAILED", failureCode: "STALE_OR_RETRYABLE" },
    });
    await prisma.visitorOffer.deleteMany({ where: { id: existing.id, status: "FAILED" } });
  }
  // IP is audit data, not customer identity: shared Wi-Fi and Shopify's proxy
  // must never cause different visitors to share a discount code or timer.

  const eligibleVariantIds = input.session.products.filter((product: any) => product.offerEligible).map((product: any) => product.shopifyVariantId);
  const percentageVariantIds = input.session.products.filter((product: any) => !product.offerEligible).map((product: any) => product.shopifyVariantId);
  if (!eligibleVariantIds.length) throw new Error("No products are enabled for the visitor offer");
  const now = new Date();
  const sessionEnd = new Date(input.session.endsAt).getTime();
  const tierOneEndsAt = new Date(Math.min(sessionEnd, now.getTime() + input.session.tierOneSeconds * 1000));
  const tierTwoEndsAt = new Date(Math.min(sessionEnd, tierOneEndsAt.getTime() + input.session.tierTwoSeconds * 1000));
  const offerId = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const tierOneCode = offerCode(1);
  const tierTwoCode = offerCode(2);
  // Reserve the unique visitor/session key before external mutations. Concurrent
  // tabs must not create independent codes and reset the same visitor's timer.
  const reserved = await prisma.visitorOffer.create({ data: {
    shop: input.shop, liveSessionId: input.session.id, visitorKeyHash, ipHash,
    tierOneCode, tierOneDiscountId: "", tierOneEndsAt,
    tierTwoCode, tierTwoDiscountId: "", tierTwoEndsAt,
    status: "PENDING",
  } }).catch(async () => {
    const ready = await findReadyOffer(input.shop, input.session.id, visitorKeyHash);
    if (ready) return ready;
    throw new OfferServiceError("OFFER_PENDING", 409, 1);
  });
  if (reserved.status === "ACTIVE") return reserved;
  let tierOneDiscountId = "";
  let tierTwoDiscountId = "";
  try {
  tierOneDiscountId = await createTierDiscount(admin, {
    title: `LORVE ${input.session.id} ${offerId} T1`, code: tierOneCode, startsAt: now, endsAt: tierOneEndsAt,
    fixedPriceVariantIds: eligibleVariantIds,
    percentageVariantIds,
    discountPercent: input.session.discountPercent,
    fixedPrice: input.session.tierOnePrice,
    maxFixedQuantity: input.session.offerCampaign?.maxFixedQuantity ?? 1,
    hostName: input.session.host.name,
  });
  tierTwoDiscountId = tierTwoEndsAt > tierOneEndsAt ? await createTierDiscount(admin, {
    title: `LORVE ${input.session.id} ${offerId} T2`, code: tierTwoCode, startsAt: tierOneEndsAt, endsAt: tierTwoEndsAt,
    fixedPriceVariantIds: eligibleVariantIds,
    percentageVariantIds,
    discountPercent: input.session.discountPercent,
    fixedPrice: input.session.tierTwoPrice,
    maxFixedQuantity: input.session.offerCampaign?.maxFixedQuantity ?? 1,
    hostName: input.session.host.name,
  }) : tierOneDiscountId;
  return await prisma.visitorOffer.update({ where: { id: reserved.id }, data: {
    tierOneDiscountId, tierTwoDiscountId, status: "ACTIVE", activatedAt: new Date(), failureCode: null,
  } });
  } catch (error) {
    for (const id of [...new Set([tierOneDiscountId, tierTwoDiscountId].filter(Boolean))]) {
      await deactivateCodeDiscount(admin, id).catch(() => undefined);
    }
    await prisma.visitorOffer.update({ where: { id: reserved.id }, data: {
      status: "FAILED",
      failureCode: error instanceof OfferServiceError ? error.code : "DISCOUNT_CREATE_FAILED",
      retryCount: { increment: 1 },
      tierOneDiscountId,
      tierTwoDiscountId,
    } });
    logOffer("creation_failed", {
      shop: input.shop,
      sessionId: input.session.id,
      offerId: reserved.id,
      visitor: visitorKeyHash.slice(0, 12),
      error: error instanceof Error ? error.name : "UNKNOWN",
    });
    throw new OfferServiceError("OFFER_CREATE_FAILED", 503, 2);
  }
}
