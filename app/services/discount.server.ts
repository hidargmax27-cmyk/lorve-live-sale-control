/* eslint-disable @typescript-eslint/no-explicit-any */
type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

export async function createLiveSaleDiscount(admin: AdminClient, session: any) {
  const functionId = process.env.SHOPIFY_DISCOUNT_FUNCTION_ID;
  if (!functionId) return { configured: false as const, id: null };
  const config = {
    variantIds: session.products.map((item: any) => item.shopifyVariantId),
    discountPercent: session.discountPercent,
    message: `${session.host.name} LIVE SALE`,
  };
  const response = await admin.graphql(`#graphql
    mutation CreateLiveSaleDiscount($discount: DiscountAutomaticAppInput!) {
      discountAutomaticAppCreate(automaticAppDiscount: $discount) {
        automaticAppDiscount { discountId title status }
        userErrors { field message code }
      }
    }
  `, { variables: { discount: {
    title: session.title,
    functionId,
    startsAt: session.startsAt.toISOString(),
    endsAt: session.endsAt.toISOString(),
    discountClasses: ["PRODUCT"],
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
    metafields: [{ namespace: "$app", key: "live_sale_config", type: "json", value: JSON.stringify(config) }],
  } } });
  const payload = (await response.json()) as any;
  const errors = payload.data?.discountAutomaticAppCreate?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((item: any) => item.message).join("; "));
  return { configured: true as const, id: payload.data.discountAutomaticAppCreate.automaticAppDiscount.discountId as string };
}

export async function updateLiveSaleDiscount(admin: AdminClient, discountId: string | null, session: any) {
  if (!discountId) return;
  const config = { variantIds: session.products.map((item: any) => item.shopifyVariantId), discountPercent: session.discountPercent, message: `${session.host.name} LIVE SALE` };
  const response = await admin.graphql(`#graphql
    mutation UpdateLiveSaleDiscountConfig($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { metafields { id key } userErrors { field message code } }
    }
  `, { variables: { metafields: [{ ownerId: discountId, namespace: "$app", key: "live_sale_config", type: "json", value: JSON.stringify(config) }] } });
  const payload = (await response.json()) as any;
  const errors = payload.data?.metafieldsSet?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((item: any) => item.message).join("; "));
}
