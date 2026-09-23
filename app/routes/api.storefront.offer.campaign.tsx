import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

const noStoreHeaders = { "Cache-Control": "no-store" };

const numericId = (gid: string) => gid.split("/").pop() || gid;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const context = await authenticate.public.appProxy(request);
  if (!context.admin || !context.session) {
    return Response.json({ active: false }, { status: 503, headers: noStoreHeaders });
  }

  const now = new Date();
  const campaign = await prisma.offerCampaign.findFirst({
    where: {
      shop: context.session.shop,
      type: "FIRST_ORDER",
      enabled: true,
      startsAt: { lte: now },
      endsAt: { gt: now },
      products: { some: { policy: { oneDollarEligible: true } } },
    },
    include: {
      products: {
        where: { policy: { oneDollarEligible: true } },
        include: { policy: true },
        orderBy: { position: "asc" },
      },
    },
    orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
  });

  if (!campaign) {
    return Response.json({ active: false }, { headers: noStoreHeaders });
  }

  const url = new URL(request.url);
  const customerId = url.searchParams.get("logged_in_customer_id");
  let eligible = false;
  let requiresLogin = !customerId;

  if (customerId) {
    const response = await context.admin.graphql(`#graphql
      query CustomerOrderCheck($query: String!) {
        orders(first: 1, query: $query) { nodes { id } }
      }
    `, { variables: { query: `customer_id:${customerId}` } });
    const payload = await response.json() as {
      data?: { orders?: { nodes?: Array<{ id: string }> } };
    };
    eligible = (payload.data?.orders?.nodes?.length ?? 0) === 0;
    requiresLogin = false;
  }

  const seenProducts = new Set<string>();
  const products = campaign.products.flatMap(({ policy }) => {
    if (seenProducts.has(policy.shopifyProductId)) return [];
    seenProducts.add(policy.shopifyProductId);
    return [{
      productId: numericId(policy.shopifyProductId),
      variantId: numericId(policy.shopifyVariantId),
      handle: policy.productHandle,
      title: policy.title,
      variantTitle: policy.variantTitle,
      sku: policy.sku,
      imageUrl: policy.imageUrl,
      price: policy.price,
      inventory: policy.inventory,
    }];
  }).slice(0, 12);

  return Response.json({
    active: true,
    eligible,
    requiresLogin,
    campaign: {
      id: campaign.id,
      name: campaign.name,
      fixedPrice: campaign.fixedPrice,
      maxFixedQuantity: campaign.maxFixedQuantity,
      startsAt: campaign.startsAt.toISOString(),
      endsAt: campaign.endsAt.toISOString(),
    },
    products,
  }, { headers: noStoreHeaders });
};
