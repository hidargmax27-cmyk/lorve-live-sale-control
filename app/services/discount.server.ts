/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from "../db.server";
import { env } from "cloudflare:workers";

type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

export async function createLiveSaleDiscount(admin: AdminClient, session: any) {
  const functionId = env.SHOPIFY_DISCOUNT_FUNCTION_ID;
  if (!functionId) return { configured: false as const, id: null };
  const config = {
    // The automatic discount remains the ordinary LIVE SALE path for visitors
    // who have not started a personal offer. Include every session product;
    // the visitor code replaces this product discount when it is applied.
    percentageVariantIds: session.products.map((item: any) => item.shopifyVariantId),
    discountPercent: session.discountPercent,
    message: `${session.host.name} LIVE SALE`,
  };
  const discountInput = {
    title: session.title,
    functionId,
    startsAt: session.startsAt.toISOString(),
    endsAt: session.endsAt.toISOString(),
    discountClasses: ["PRODUCT"],
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
    metafields: [{ namespace: "$app", key: "live_sale_config", type: "json", value: JSON.stringify(config) }],
  };

  // Reuse the discount already owned by an earlier session with this host/title.
  // This avoids both Shopify's unique-title error and requiring read_discounts just
  // to rediscover an ID the app has already persisted.
  const priorSession = session.shopifyDiscountId ? null : await prisma.liveSession.findFirst({
    where: {
      shop: session.shop,
      title: session.title,
      shopifyDiscountId: { not: null },
      ...(session.id ? { id: { not: session.id } } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: { shopifyDiscountId: true },
  });
  const existingDiscountId = session.shopifyDiscountId ?? priorSession?.shopifyDiscountId ?? null;

  const response = existingDiscountId
    ? await admin.graphql(`#graphql
        mutation UpdateLiveSaleDiscount($id: ID!, $discount: DiscountAutomaticAppInput!) {
          discountAutomaticAppUpdate(id: $id, automaticAppDiscount: $discount) {
            automaticAppDiscount { discountId title status }
            userErrors { field message code }
          }
        }
      `, { variables: { id: existingDiscountId, discount: discountInput } })
    : await admin.graphql(`#graphql
        mutation CreateLiveSaleDiscount($discount: DiscountAutomaticAppInput!) {
          discountAutomaticAppCreate(automaticAppDiscount: $discount) {
            automaticAppDiscount { discountId title status }
            userErrors { field message code }
          }
        }
      `, { variables: { discount: discountInput } });
  const payload = (await response.json()) as any;
  const result = existingDiscountId ? payload.data?.discountAutomaticAppUpdate : payload.data?.discountAutomaticAppCreate;
  const errors = result?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((item: any) => item.message).join("; "));
  return { configured: true as const, id: result.automaticAppDiscount.discountId as string };
}

export async function updateLiveSaleDiscount(admin: AdminClient, discountId: string | null, session: any) {
  if (!discountId) return;
  const functionId = env.SHOPIFY_DISCOUNT_FUNCTION_ID;
  if (!functionId) return;
  const config = {
    percentageVariantIds: session.products.map((item: any) => item.shopifyVariantId),
    discountPercent: session.discountPercent,
    message: `${session.host.name} LIVE SALE`,
  };
  const response = await admin.graphql(`#graphql
    mutation UpdateRotatedLiveSaleDiscount($id: ID!, $discount: DiscountAutomaticAppInput!) {
      discountAutomaticAppUpdate(id: $id, automaticAppDiscount: $discount) {
        automaticAppDiscount { discountId status }
        userErrors { field message code }
      }
    }
  `, { variables: { id: discountId, discount: {
    title: session.title,
    functionId,
    startsAt: session.startsAt.toISOString(),
    endsAt: session.endsAt.toISOString(),
    discountClasses: ["PRODUCT"],
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
    metafields: [{ namespace: "$app", key: "live_sale_config", type: "json", value: JSON.stringify(config) }],
  } } });
  const payload = (await response.json()) as any;
  const errors = payload.data?.discountAutomaticAppUpdate?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((item: any) => item.message).join("; "));
}
