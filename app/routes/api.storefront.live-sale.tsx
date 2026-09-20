import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { getCurrentLiveVisitorCampaign } from "../services/offer-campaign.server";

const storefrontHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=15, stale-while-revalidate=30",
  "Content-Type": "application/json; charset=utf-8",
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const requestedShop = new URL(request.url).searchParams.get("shop");
  const configuredShop = process.env.SHOPIFY_SHOP_DOMAIN;
  const shop = requestedShop || configuredShop;
  if (!shop) {
    return Response.json({ live: false, error: "Unknown shop" }, { status: 404, headers: storefrontHeaders });
  }

  const now = new Date();
  const session = await prisma.liveSession.findFirst({
    where: { shop, status: { in: ["LIVE", "SCHEDULED"] }, endsAt: { gt: now } },
    include: { host: true, products: { where: { active: true }, orderBy: { position: "asc" } } },
    orderBy: { createdAt: "desc" },
  });

  if (!session || session.startsAt > now) {
    return Response.json({ live: false }, { headers: storefrontHeaders });
  }

  const campaign = await getCurrentLiveVisitorCampaign(shop, session.offerCampaignId, now);
  const campaignVariantIds = new Set(campaign?.products.map((item) => item.policy.shopifyVariantId) ?? []);

  return Response.json({
    live: true,
    sessionId: session.id,
    hostName: session.host.name,
    startsAt: session.startsAt.toISOString(),
    endsAt: session.endsAt.toISOString(),
    discountPercent: campaign?.discountPercent ?? session.discountPercent,
    offerCampaign: campaign ? { id: campaign.id, name: campaign.name, fixedPrice: campaign.fixedPrice } : null,
    products: session.products.map((product) => ({
      productId: product.shopifyProductId,
      variantId: product.shopifyVariantId,
      handle: product.productHandle,
      title: product.title,
      variantTitle: product.variantTitle,
      sku: product.sku,
      imageUrl: product.imageUrl,
      originalPrice: product.price,
      salePrice: campaignVariantIds.has(product.shopifyVariantId) ? product.price : product.salePrice,
      offerEligible: campaignVariantIds.has(product.shopifyVariantId),
      inventory: product.inventory,
    })),
  }, { headers: storefrontHeaders });
};
