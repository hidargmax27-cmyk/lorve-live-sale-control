/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from "../db.server";

type AdminClient = {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
};

const FALLBACK_START = "2000-01-01T00:00:00.000Z";
const FALLBACK_END = "2000-01-01T00:01:00.000Z";

export async function syncFirstOrderCampaignStorefront(admin: AdminClient, shop: string) {
  const now = new Date();
  const campaign = await prisma.offerCampaign.findFirst({
    where: {
      shop,
      type: "FIRST_ORDER",
      enabled: true,
      startsAt: { lte: now },
      endsAt: { gt: now },
    },
    include: { products: { include: { policy: true }, orderBy: { position: "asc" } } },
    orderBy: { updatedAt: "desc" },
  });
  const productIds = campaign
    ? [...new Set(campaign.products.map((item) => item.policy.shopifyProductId))]
    : [];
  const fields = [
    { key: "name", value: campaign?.name ?? "FIRST ORDER $1" },
    { key: "status", value: campaign ? "ACTIVE" : "INACTIVE" },
    { key: "campaign_type", value: "FIRST_ORDER" },
    { key: "fixed_price", value: String(campaign?.fixedPrice ?? 1) },
    { key: "max_quantity", value: String(campaign?.maxFixedQuantity ?? 1) },
    { key: "starts_at", value: campaign?.startsAt.toISOString() ?? FALLBACK_START },
    { key: "ends_at", value: campaign?.endsAt.toISOString() ?? FALLBACK_END },
    ...(productIds.length ? [{ key: "products", value: JSON.stringify(productIds) }] : []),
  ];
  const response = await admin.graphql(`#graphql
    mutation PublishFirstOrderCampaign($handle: MetaobjectHandleInput!, $metaobject: MetaobjectUpsertInput!) {
      metaobjectUpsert(handle: $handle, metaobject: $metaobject) {
        metaobject { id handle }
        userErrors { field message code }
      }
    }
  `, {
    variables: {
      handle: { type: "$app:offer_campaign", handle: "current-first-order-offer" },
      metaobject: { fields },
    },
  });
  const payload = await response.json() as any;
  const errors = payload.data?.metaobjectUpsert?.userErrors ?? payload.errors ?? [];
  if (errors.length) throw new Error(errors.map((error: any) => error.message).join("; "));
  return { active: Boolean(campaign), campaignId: campaign?.id ?? null, products: productIds.length };
}
