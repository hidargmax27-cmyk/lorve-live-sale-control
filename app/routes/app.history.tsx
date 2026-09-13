import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return prisma.liveSession.findMany({ where: { shop: session.shop }, include: { host: true, products: { where: { active: true } }, rotations: { orderBy: { createdAt: "desc" }, take: 1 } }, orderBy: { createdAt: "desc" }, take: 50 });
};

export default function History() {
  const sessions = useLoaderData<typeof loader>();
  return <s-page heading="LIVE SALE 场次记录"><s-button slot="primary-action" href="/app">创建新场次</s-button><s-section>{sessions.length === 0 ? <s-paragraph>尚无记录。</s-paragraph> : <div style={{display:"grid",gap:12}}>{sessions.map((session) => <div key={session.id} style={{display:"grid",gridTemplateColumns:"2fr 1fr 1fr 1fr 2fr",padding:16,border:"1px solid #ddd",alignItems:"center"}}><b>{session.title}</b><span>{session.status}</span><span>{session.products.length} SKU</span><span>轮换 {session.currentRotation} 次</span><span>{new Date(session.startsAt).toLocaleString()} – {new Date(session.endsAt).toLocaleString()}</span></div>)}</div>}</s-section></s-page>;
}
