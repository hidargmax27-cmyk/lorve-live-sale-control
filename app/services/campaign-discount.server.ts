/* eslint-disable @typescript-eslint/no-explicit-any */
import { env } from "cloudflare:workers";
import prisma from "../db.server";

type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

export async function syncOfferCampaignDiscount(admin: AdminClient, shop: string, campaignId: string) {
  const campaign = await prisma.offerCampaign.findFirstOrThrow({
    where: { id: campaignId, shop },
    include: { products: { include: { policy: true }, orderBy: { position: "asc" } } },
  });
  if (campaign.type !== "FIRST_ORDER") return { configured: false as const, id: null };
  const functionId = env.SHOPIFY_DISCOUNT_FUNCTION_ID;
  if (!functionId) throw new Error("SHOPIFY_DISCOUNT_FUNCTION_ID is missing");
  const title = `LORVE $1 ${campaign.type} ${campaign.id}`;
  const lookup = await admin.graphql(`#graphql
    query FindCampaignDiscount($query: String!) {
      automaticDiscountNodes(first: 10, query: $query) { nodes { id automaticDiscount { ... on DiscountAutomaticApp { title } } } }
    }
  `, { variables: { query: `title:${JSON.stringify(title)}` } });
  const lookupPayload = await lookup.json() as any;
  const existing = lookupPayload.data?.automaticDiscountNodes?.nodes?.find((node: any) => node.automaticDiscount?.title === title);
  const startsAt = campaign.enabled ? campaign.startsAt : new Date(0);
  const endsAt = campaign.enabled ? campaign.endsAt : new Date(1);
  const discount = {
    title,
    functionId,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    discountClasses: ["PRODUCT"],
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
    metafields: [{ namespace: "$app", key: "live_sale_config", type: "json", value: JSON.stringify({
      eligibilityType: campaign.type,
      fixedPriceVariantIds: campaign.products.map((item) => item.policy.shopifyVariantId),
      percentageVariantIds: [],
      fixedPrice: campaign.fixedPrice,
      maxQuantity: campaign.maxFixedQuantity,
      message: campaign.name,
    }) }],
  };
  const response = existing
    ? await admin.graphql(`#graphql
        mutation UpdateCampaignDiscount($id: ID!, $discount: DiscountAutomaticAppInput!) {
          discountAutomaticAppUpdate(id: $id, automaticAppDiscount: $discount) { automaticAppDiscount { discountId status } userErrors { field message code } }
        }
      `, { variables: { id: existing.id, discount } })
    : await admin.graphql(`#graphql
        mutation CreateCampaignDiscount($discount: DiscountAutomaticAppInput!) {
          discountAutomaticAppCreate(automaticAppDiscount: $discount) { automaticAppDiscount { discountId status } userErrors { field message code } }
        }
      `, { variables: { discount } });
  const payload = await response.json() as any;
  const result = existing ? payload.data?.discountAutomaticAppUpdate : payload.data?.discountAutomaticAppCreate;
  const errors = result?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((item: any) => item.message).join("; "));
  return { configured: true as const, id: result.automaticAppDiscount.discountId as string };
}
