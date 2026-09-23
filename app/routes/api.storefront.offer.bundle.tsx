import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { ensureBuildStackDiscount } from "../services/bundle-discount.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const context = await authenticate.public.appProxy(request);
  if (!context.admin || !context.session) {
    return Response.json({ ok: false, errorCode: "STORE_SESSION_UNAVAILABLE" }, { status: 503 });
  }
  try {
    const code = await ensureBuildStackDiscount(context.admin);
    return Response.json({ ok: true, code }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.warn(JSON.stringify({ scope: "bundle_discount", event: "ensure_failed", error: error instanceof Error ? error.name : "UNKNOWN" }));
    return Response.json({ ok: false, errorCode: "BUNDLE_DISCOUNT_UNAVAILABLE" }, { status: 503 });
  }
};

export const loader = () => Response.json({ ok: false, errorCode: "POST_ONLY" }, { status: 405 });
