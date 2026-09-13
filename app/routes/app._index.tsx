import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { loadEligibleCatalog } from "../services/catalog.server";
import { createLiveSession, ensureHosts, publishLiveSession } from "../services/live-sale.server";
import prisma from "../db.server";
import { createLiveSaleDiscount } from "../services/discount.server";

function number(form: FormData, key: string, fallback: number) {
  const value = Number(form.get(key));
  return Number.isFinite(value) ? value : fallback;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [hosts, catalog, recentSessions] = await Promise.all([
    ensureHosts(),
    loadEligibleCatalog(admin),
    prisma.liveSession.findMany({
      where: { shop: session.shop },
      include: { host: true, products: { orderBy: { position: "asc" } } },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
  ]);
  return { hosts, catalog, recentSessions, shop: session.shop };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  try {
    const form = await request.formData();
    const catalog = await loadEligibleCatalog(admin);
    const start = String(form.get("startsAt") || "");
    const selectedIds = form.getAll("variantId").map(String);
    if (selectedIds.length === 0) throw new Error("请至少选择一个直播商品。");
    const liveSession = await createLiveSession({
      shop: session.shop,
      hostId: String(form.get("hostId")),
      startsAt: start ? new Date(start) : new Date(),
      durationHours: number(form, "durationHours", 8),
      rotationMinutes: number(form, "rotationMinutes", 60),
      batchSize: selectedIds.length,
      discountPercent: Math.min(70, Math.max(1, number(form, "discountPercent", 20))),
      priceCap: number(form, "priceCap", 150),
      minInventory: Math.max(1, number(form, "minInventory", 1)),
      selectedIds,
      catalog,
    });
    const metaobject = await publishLiveSession(admin, liveSession);
    const discount = await createLiveSaleDiscount(admin, liveSession);
    if (discount.id) await prisma.liveSession.update({ where: { id: liveSession.id }, data: { shopifyDiscountId: discount.id } });
    const discountNote = discount.configured ? "折扣已启用。" : "折扣 Function 部署后填入 ID 即可自动启用。";
    return { ok: true, message: `${liveSession.host.name} 的 LIVE SALE 已发布，共 ${liveSession.products.length} 个可售 SKU。${discountNote}`, sessionId: liveSession.id, metaobjectId: metaobject.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "创建失败" };
  }
};

export default function Dashboard() {
  const { hosts, catalog, recentSessions, shop } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const app = useAppBridge();
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [priceCap, setPriceCap] = useState(150);
  const [minInventory, setMinInventory] = useState(1);
  const eligible = useMemo(() => catalog.filter((item) => item.inventory >= minInventory && item.price <= priceCap), [catalog, minInventory, priceCap]);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return eligible;
    return eligible.filter((item) => `${item.productTitle} ${item.variantTitle} ${item.sku}`.toLowerCase().includes(term));
  }, [eligible, query]);
  const selectedProducts = useMemo(() => catalog.filter((item) => selected.includes(item.variantId)), [catalog, selected]);

  useEffect(() => {
    if (result?.message) app.toast.show(result.message, { isError: !result.ok });
  }, [app, result]);
  const toggle = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const localStart = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

  return (
    <s-page heading="LORVE LIVE SALE CONTROL">
      <s-button slot="primary-action" href="/app/history">查看场次记录</s-button>
      <style>{styles}</style>
      <div className="statusBar">
        <div className="connection"><i /><span>已连接</span><b>{shop}</b></div>
        <div className="metrics"><span><b>{catalog.length}</b> 个商品变体</span><span><b>{catalog.filter((v) => v.inventory > 0).length}</b> 个有库存</span></div>
      </div>
      {result && <div className={result.ok ? "notice success" : "notice error"}>{result.message}</div>}
      <Form method="post">
        {selected.map((id) => <input key={id} type="hidden" name="variantId" value={id} />)}
        <div className="workspace">
          <main className="mainColumn">
            <section className="card">
              <div className="cardHead"><div><h2>场次设置</h2><p>选择主播并安排直播时间</p></div></div>
              <div className="fields four">
                <label>主播<select name="hostId" defaultValue={hosts[0]?.id}>{hosts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
                <label>开始时间<input name="startsAt" type="datetime-local" defaultValue={localStart} /></label>
                <label>持续时间（小时）<input name="durationHours" type="number" min="1" max="24" defaultValue="8" /></label>
                <label>轮换间隔（分钟）<input name="rotationMinutes" type="number" min="15" step="15" defaultValue="60" /></label>
              </div>
            </section>
            <section className="card">
              <div className="cardHead"><div><h2>销售规则</h2><p>规则只用于过滤候选商品，不限制最终选择数量</p></div></div>
              <div className="fields three">
                <label>折扣比例<input name="discountPercent" type="number" min="1" max="70" defaultValue="20" /></label>
                <label>单价上限<input name="priceCap" type="number" min="1" value={priceCap} onChange={(e) => setPriceCap(Number(e.currentTarget.value))} /></label>
                <label>最低库存<input name="minInventory" type="number" min="1" value={minInventory} onChange={(e) => setMinInventory(Number(e.currentTarget.value))} /></label>
              </div>
            </section>
            <section className="card productCard">
              <div className="cardHead productHead"><div><h2>直播商品</h2><p>按商品名或 SKU 查找，选择数量不限</p></div><span className="count">已选 {selected.length}</span></div>
              <div className="toolbar"><input aria-label="搜索商品" type="search" placeholder="搜索商品名或 SKU" value={query} onChange={(e) => setQuery(e.currentTarget.value)} /><button type="button" onClick={() => setSelected((current) => [...new Set([...current, ...visible.map((item) => item.variantId)])])}>全选当前结果</button><button type="button" onClick={() => setSelected([])}>清空</button></div>
              {visible.length === 0 ? <div className="empty">没有符合当前规则的商品。</div> : <div className="productList">{visible.map((item) => {
                const checked = selected.includes(item.variantId);
                return <label className={`productRow ${checked ? "selected" : ""}`} key={item.variantId}>
                  <input type="checkbox" checked={checked} onChange={() => toggle(item.variantId)} />
                  <div className="thumb">{item.imageUrl ? <img src={item.imageUrl} alt="" /> : <span>LORVE</span>}</div>
                  <div className="productInfo"><b>{item.productTitle}</b><small>{item.variantTitle} · SKU {item.sku}</small></div>
                  <div className="stock">{item.inventory} 件库存</div><div className="price">${item.price.toFixed(2)}</div>
                </label>;
              })}</div>}
            </section>
          </main>
          <aside className="card selectionPanel">
            <div className="cardHead"><div><h2>已选商品</h2><p>{selected.length === 0 ? "还没有选择商品" : `共 ${selected.length} 个商品`}</p></div></div>
            <div className="selectedList">{selectedProducts.length === 0 ? <div className="selectionEmpty">从左侧列表选择本场直播商品</div> : selectedProducts.map((item) => <div className="selectedItem" key={item.variantId}><div className="miniThumb">{item.imageUrl ? <img src={item.imageUrl} alt="" /> : null}</div><div><b>{item.productTitle}</b><small>SKU {item.sku}</small></div><button type="button" aria-label={`移除 ${item.productTitle}`} onClick={() => toggle(item.variantId)}>×</button></div>)}</div>
            <div className="publishArea"><div className="total"><span>发布商品</span><b>{selected.length}</b></div><button className="publish" type="submit" disabled={navigation.state !== "idle" || selected.length === 0}>{navigation.state === "submitting" ? "正在发布…" : "发布 LIVE SALE"}</button><p>发布后首页区块将读取本场商品和结束时间。商品后台原价不会被修改。</p></div>
          </aside>
        </div>
      </Form>
      <section className="card recent"><div className="cardHead"><div><h2>最近场次</h2><p>最近创建的直播销售场次</p></div></div>{recentSessions.length === 0 ? <div className="empty">尚无场次。</div> : recentSessions.map((session) => <div className="sessionRow" key={session.id}><b>{session.title}</b><span>{session.status}</span><span>{session.products.length} 个商品</span><span>{new Date(session.startsAt).toLocaleString()}</span></div>)}</section>
    </s-page>
  );
}

const styles = `:root{--text:#202223;--muted:#6d7175;--line:#e1e3e5;--surface:#fff;--soft:#f6f6f7;--accent:#303030}*{box-sizing:border-box}.statusBar{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:14px 16px;margin-bottom:16px;background:var(--surface);border:1px solid var(--line);border-radius:10px}.connection,.metrics{display:flex;align-items:center;gap:10px}.connection i{width:8px;height:8px;border-radius:50%;background:#29845a}.connection span,.metrics span{color:var(--muted);font-size:13px}.connection b{font-size:13px}.metrics{gap:24px}.metrics b{color:var(--text);font-size:16px}.workspace{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start}.mainColumn{min-width:0}.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:20px;margin-bottom:16px;box-shadow:0 1px 0 rgba(0,0,0,.03)}.cardHead{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:18px}.cardHead h2{font-size:16px;line-height:1.3;margin:0;color:var(--text)}.cardHead p{font-size:13px;color:var(--muted);margin:4px 0 0}.fields{display:grid;gap:14px}.fields.four{grid-template-columns:repeat(4,minmax(0,1fr))}.fields.three{grid-template-columns:repeat(3,minmax(0,1fr))}label{font-size:13px;font-weight:600;color:var(--text)}input,select{width:100%;margin-top:7px;border:1px solid #c9cccf;border-radius:7px;padding:10px 11px;background:#fff;color:var(--text);font:inherit;outline:none}input:focus,select:focus{border-color:#458fff;box-shadow:0 0 0 1px #458fff}.count{font-size:12px;font-weight:600;background:#eaf4ff;color:#005bd3;padding:5px 9px;border-radius:999px}.toolbar{display:grid;grid-template-columns:1fr auto auto;gap:8px;margin-bottom:12px}.toolbar input{margin:0}.toolbar button,.selectedItem button{border:1px solid #c9cccf;background:#fff;border-radius:7px;padding:9px 12px;cursor:pointer;color:var(--text)}.productList{border:1px solid var(--line);border-radius:8px;overflow:hidden;max-height:560px;overflow-y:auto}.productRow{display:grid;grid-template-columns:22px 48px minmax(0,1fr) 90px 80px;gap:12px;align-items:center;padding:10px 12px;border-bottom:1px solid var(--line);cursor:pointer;text-transform:none;letter-spacing:0}.productRow:last-child{border-bottom:0}.productRow:hover{background:#fafafa}.productRow.selected{background:#f1f7fe}.productRow input{width:16px;height:16px;margin:0}.thumb,.miniThumb{background:var(--soft);border-radius:6px;overflow:hidden;display:grid;place-items:center}.thumb{width:48px;height:48px;font-size:9px}.thumb img,.miniThumb img{width:100%;height:100%;object-fit:cover}.productInfo{min-width:0}.productInfo b,.selectedItem b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px}.productInfo small,.selectedItem small{display:block;color:var(--muted);font-weight:400;margin-top:3px}.stock,.price{font-size:13px;text-align:right;font-weight:500}.selectionPanel{position:sticky;top:16px;padding:0;overflow:hidden}.selectionPanel .cardHead{padding:20px 20px 0}.selectedList{max-height:460px;overflow-y:auto;padding:0 12px}.selectionEmpty{color:var(--muted);font-size:13px;text-align:center;padding:42px 12px}.selectedItem{display:grid;grid-template-columns:40px minmax(0,1fr) 32px;gap:10px;align-items:center;padding:10px 8px;border-top:1px solid var(--line)}.miniThumb{width:40px;height:40px}.selectedItem button{font-size:20px;padding:0;width:30px;height:30px;line-height:1}.publishArea{border-top:1px solid var(--line);background:var(--soft);padding:16px 20px}.total{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;font-size:13px}.total b{font-size:18px}.publish{width:100%;border:0;border-radius:7px;background:var(--accent);color:#fff;padding:12px 16px;font-weight:650;cursor:pointer}.publish:disabled{opacity:.45;cursor:not-allowed}.publishArea p{font-size:11px;line-height:1.45;color:var(--muted);margin:12px 0 0}.notice{padding:12px 14px;margin-bottom:16px;border-radius:8px;font-size:13px}.success{background:#e9f6ee;color:#0c5132}.error{background:#fff0f0;color:#8e1f0b}.empty{padding:36px;text-align:center;background:var(--soft);color:var(--muted);font-size:13px;border-radius:8px}.recent{margin-top:4px}.sessionRow{display:grid;grid-template-columns:2fr 1fr 1fr 2fr;gap:16px;padding:12px 0;border-top:1px solid var(--line);font-size:13px;color:var(--muted)}.sessionRow b{color:var(--text)}@media(max-width:1050px){.workspace{grid-template-columns:1fr}.selectionPanel{position:static}.fields.four{grid-template-columns:repeat(2,1fr)}}@media(max-width:700px){.statusBar,.metrics{align-items:flex-start}.statusBar{flex-direction:column}.fields.four,.fields.three{grid-template-columns:1fr}.toolbar{grid-template-columns:1fr 1fr}.toolbar input{grid-column:1/-1}.productRow{grid-template-columns:22px 44px 1fr}.stock,.price{grid-column:3;text-align:left}.metrics{flex-wrap:wrap}}`;

export const headers: HeadersFunction = (args) => boundary.headers(args);
