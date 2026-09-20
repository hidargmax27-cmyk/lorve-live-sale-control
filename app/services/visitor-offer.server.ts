/* eslint-disable @typescript-eslint/no-explicit-any */
import { env } from "cloudflare:workers";
import prisma from "../db.server";

type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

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

export async function getOrCreateVisitorOffer(admin: AdminClient, input: {
  shop: string;
  session: any;
  deviceId: string;
  ip: string;
  userAgent: string;
}) {
  const visitorKeyHash = await sha256(`${input.shop}|${input.deviceId}|${input.userAgent.slice(0, 160)}`);
  const ipHash = input.ip ? await sha256(`${input.shop}|${input.ip}`) : null;
  const existing = await prisma.visitorOffer.findUnique({
    where: { shop_liveSessionId_visitorKeyHash: { shop: input.shop, liveSessionId: input.session.id, visitorKeyHash } },
  });
  if (existing) {
    if (!existing.tierOneDiscountId || !existing.tierTwoDiscountId) throw new Error("OFFER_PENDING");
    return existing;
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
  } }).catch(() => { throw new Error("OFFER_PENDING"); });
  try {
  const tierOneDiscountId = await createTierDiscount(admin, {
    title: `LORVE ${input.session.id} ${offerId} T1`, code: tierOneCode, startsAt: now, endsAt: tierOneEndsAt,
    fixedPriceVariantIds: eligibleVariantIds,
    percentageVariantIds,
    discountPercent: input.session.discountPercent,
    fixedPrice: input.session.tierOnePrice,
    maxFixedQuantity: input.session.offerCampaign?.maxFixedQuantity ?? 1,
    hostName: input.session.host.name,
  });
  const tierTwoDiscountId = tierTwoEndsAt > tierOneEndsAt ? await createTierDiscount(admin, {
    title: `LORVE ${input.session.id} ${offerId} T2`, code: tierTwoCode, startsAt: tierOneEndsAt, endsAt: tierTwoEndsAt,
    fixedPriceVariantIds: eligibleVariantIds,
    percentageVariantIds,
    discountPercent: input.session.discountPercent,
    fixedPrice: input.session.tierTwoPrice,
    maxFixedQuantity: input.session.offerCampaign?.maxFixedQuantity ?? 1,
    hostName: input.session.host.name,
  }) : tierOneDiscountId;
  return await prisma.visitorOffer.update({ where: { id: reserved.id }, data: {
    tierOneDiscountId, tierTwoDiscountId,
  } });
  } catch (error) {
    // An incomplete offer never exposes codes; any orphan code expires at the
    // pre-set deadline. Release the reservation so the visitor can retry.
    await prisma.visitorOffer.delete({ where: { id: reserved.id } });
    throw error;
  }
}
