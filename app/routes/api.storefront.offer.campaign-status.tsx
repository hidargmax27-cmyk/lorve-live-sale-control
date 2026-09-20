import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const context = await authenticate.public.appProxy(request);
  if (!context.admin || !context.session) return Response.json({ active: false }, { status: 503 });
  const url = new URL(request.url);
  const rawVariantId = url.searchParams.get("variantId") || "";
  const variantId = rawVariantId.startsWith("gid://") ? rawVariantId : `gid://shopify/ProductVariant/${rawVariantId}`;
  const now = new Date();
  const campaign = await prisma.offerCampaign.findFirst({
    where: {
      shop: context.session.shop,
      type: "FIRST_ORDER",
      enabled: true,
      startsAt: { lte: now },
      endsAt: { gt: now },
      products: { some: { policy: { shopifyVariantId: variantId, oneDollarEligible: true } } },
    },
    orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }],
  });
  if (!campaign) return Response.json({ active: false }, { headers: { "Cache-Control": "no-store" } });
  const customerId = url.searchParams.get("logged_in_customer_id");
  if (!customerId) {
    return Response.json({ active: true, eligible: false, requiresLogin: true, name: campaign.name, fixedPrice: campaign.fixedPrice }, { headers: { "Cache-Control": "no-store" } });
  }
  const response = await context.admin.graphql(`#graphql
    query CustomerOrderCheck($query: String!) { orders(first: 1, query: $query) { nodes { id } } }
  `, { variables: { query: `customer_id:${customerId}` } });
  const payload = await response.json() as { data?: { orders?: { nodes?: Array<{ id: string }> } } };
  const eligible = (payload.data?.orders?.nodes?.length ?? 0) === 0;
  return Response.json({ active: true, eligible, requiresLogin: false, name: campaign.name, fixedPrice: campaign.fixedPrice }, { headers: { "Cache-Control": "no-store" } });
};
