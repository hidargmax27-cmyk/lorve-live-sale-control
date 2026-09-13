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
    const liveSession = await createLiveSession({
      shop: session.shop,
      hostId: String(form.get("hostId")),
      startsAt: start ? new Date(start) : new Date(),
      durationHours: number(form, "durationHours", 8),
      rotationMinutes: number(form, "rotationMinutes", 60),
      batchSize: Math.min(10, Math.max(5, number(form, "batchSize", 5))),
      discountPercent: Math.min(70, Math.max(1, number(form, "discountPercent", 20))),
      priceCap: number(form, "priceCap", 150),
      minInventory: Math.max(1, number(form, "minInventory", 1)),
      selectedIds: form.getAll("variantId").map(String),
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
  const [priceCap, setPriceCap] = useState(150);
  const [minInventory, setMinInventory] = useState(1);
  const eligible = useMemo(() => catalog.filter((item) => item.inventory >= minInventory && item.price <= priceCap), [catalog, minInventory, priceCap]);

  useEffect(() => {
    if (result?.message) app.toast.show(result.message, { isError: !result.ok });
  }, [app, result]);
  const toggle = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const localStart = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

  return (
    <s-page heading="LORVE Live Sale Control">
      <s-button slot="primary-action" href="/app/history">查看场次记录</s-button>
      <style>{styles}</style>
      <div className="hero">
        <div><span className="eyebrow">CONNECTED · {shop}</span><h2>把直播中的商品，变成首页限时特价。</h2><p>人工锁定主播主推款，系统仅在库存、价格和高价品比例范围内补足。倒计时结束后自动停止展示。</p></div>
        <div className="health"><b>{catalog.length}</b><span>ACTIVE VARIANTS</span></div>
        <div className="health good"><b>{catalog.filter((v) => v.inventory > 0).length}</b><span>IN STOCK</span></div>
      </div>
      {result && <div className={result.ok ? "notice success" : "notice error"}>{result.message}</div>}
      <Form method="post">
        <div className="layout">
          <main>
            <section className="panel">
              <div className="sectionHead"><div><span>01</span><h3>主播与场次</h3></div><small>一场默认 8 小时</small></div>
              <div className="fields four">
                <label>主播<select name="hostId" defaultValue={hosts[0]?.id}>{hosts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
                <label>开始时间<input name="startsAt" type="datetime-local" defaultValue={localStart} /></label>
                <label>持续时间<input name="durationHours" type="number" min="1" max="24" defaultValue="8" /></label>
                <label>轮换间隔<input name="rotationMinutes" type="number" min="15" step="15" defaultValue="60" /></label>
              </div>
            </section>
            <section className="panel">
              <div className="sectionHead"><div><span>02</span><h3>选品护栏</h3></div><small>系统不会完全随机</small></div>
              <div className="fields four">
                <label>每批商品<input name="batchSize" type="number" min="5" max="10" defaultValue="5" /></label>
                <label>折扣比例<input name="discountPercent" type="number" min="1" max="70" defaultValue="20" /></label>
                <label>单价上限<input name="priceCap" type="number" min="1" value={priceCap} onChange={(e) => setPriceCap(Number(e.target.value))} /></label>
                <label>最低库存<input name="minInventory" type="number" min="1" value={minInventory} onChange={(e) => setMinInventory(Number(e.target.value))} /></label>
              </div>
              <p className="rule">固定规则：零库存剔除 · 高价品最多占 20% · SKU 去重 · 人工选择优先并锁定 · 系统按库存与价格评分补足</p>
            </section>
            <section className="panel products">
              <div className="sectionHead"><div><span>03</span><h3>选择主播主推商品</h3></div><small>{selected.length} 已锁定 / {eligible.length} 符合规则</small></div>
              {eligible.length === 0 ? <div className="empty">当前没有符合规则且有库存的 SKU。</div> : <div className="productGrid">{eligible.map((item) => {
                const checked = selected.includes(item.variantId);
                return <label className={`product ${checked ? "selected" : ""}`} key={item.variantId}>
                  <input type="checkbox" name="variantId" value={item.variantId} checked={checked} onChange={() => toggle(item.variantId)} />
                  <div className="thumb">{item.imageUrl ? <img src={item.imageUrl} alt="" /> : <span>LORVE</span>}</div>
                  <div><b>{item.productTitle}</b><small>{item.variantTitle}</small><small>SKU {item.sku}</small></div>
                  <div className="price"><b>${item.price.toFixed(2)}</b><small>{item.inventory} in stock</small></div>
                </label>;
              })}</div>}
            </section>
          </main>
          <aside className="summary panel">
            <span className="eyebrow">PUBLISH CHECK</span><h3>上线前确认</h3>
            <ol><li>选择主播和时间</li><li>人工锁定主推 SKU</li><li>系统按护栏补足 5–10 件</li><li>同步首页区块和折扣配置</li></ol>
            <div className="summaryStat"><span>人工锁定</span><b>{selected.length}</b></div><div className="summaryStat"><span>系统可补选</span><b>{Math.max(eligible.length - selected.length, 0)}</b></div>
            <button className="publish" type="submit" disabled={navigation.state !== "idle"}>{navigation.state === "submitting" ? "正在发布…" : "创建并发布 LIVE SALE"}</button>
            <p className="fine">发布只更新 LORVE LIVE SALE 数据，不改商品原价。折扣由专用 Function 限定到入选 variant。</p>
          </aside>
        </div>
      </Form>
      <section className="panel recent"><div className="sectionHead"><div><span>04</span><h3>最近场次</h3></div></div>{recentSessions.length === 0 ? <div className="empty">尚无场次。完成上面的设置即可创建第一场。</div> : recentSessions.map((session) => <div className="sessionRow" key={session.id}><b>{session.title}</b><span>{session.status}</span><span>{session.products.length} SKU</span><span>{new Date(session.startsAt).toLocaleString()}</span></div>)}</section>
    </s-page>
  );
}

const styles = `:root{--ink:#111;--paper:#f5f3ef;--gold:#d8b24b;--line:#ddd9d0}*{box-sizing:border-box}.hero{background:#111;color:#fff;padding:28px 32px;display:grid;grid-template-columns:1fr 130px 130px;gap:24px;align-items:center;margin-bottom:18px}.hero h2{font-size:28px;margin:7px 0}.hero p{color:#bbb;max-width:720px;margin:0}.eyebrow{font-size:11px;letter-spacing:1.5px;color:#aa8b37}.health{border-left:1px solid #444;padding-left:20px}.health b{font-size:30px;display:block}.health span{font-size:10px;color:#aaa}.health.good b{color:#d8b24b}.layout{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:18px}.panel{border:1px solid var(--line);background:#fff;padding:22px;margin-bottom:18px}.sectionHead{display:flex;justify-content:space-between;align-items:center;margin-bottom:18px}.sectionHead>div{display:flex;align-items:center;gap:10px}.sectionHead span{background:#111;color:#fff;width:28px;height:28px;display:grid;place-items:center;font-size:11px}.sectionHead h3{margin:0;font-size:18px}.sectionHead small{color:#777}.fields{display:grid;gap:12px}.fields.four{grid-template-columns:repeat(4,1fr)}label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px}input,select{width:100%;margin-top:7px;border:1px solid #bbb;padding:11px;background:white;font:inherit}.rule,.fine{font-size:12px;color:#666;line-height:1.5}.rule{background:var(--paper);padding:10px;margin:14px 0 0}.productGrid{display:grid;gap:8px}.product{display:grid;grid-template-columns:24px 58px 1fr 110px;gap:12px;align-items:center;border:1px solid var(--line);padding:10px;text-transform:none;letter-spacing:0;cursor:pointer}.product.selected{border:2px solid var(--ink);background:#faf8f1}.product input{margin:0;width:16px}.thumb{width:58px;height:58px;background:#f2f2f2;display:grid;place-items:center;overflow:hidden;font-size:10px}.thumb img{width:100%;height:100%;object-fit:cover}.product small{display:block;color:#777;margin-top:3px}.price{text-align:right}.summary{height:max-content;position:sticky;top:18px;background:#111;color:white}.summary h3{font-size:24px;margin:8px 0}.summary ol{padding-left:20px;color:#bbb;line-height:2}.summaryStat{display:flex;justify-content:space-between;border-top:1px solid #333;padding:13px 0}.publish{border:0;background:var(--gold);color:#111;width:100%;padding:15px;font-weight:800;cursor:pointer}.publish:disabled{opacity:.6}.summary .fine{color:#888}.notice{padding:13px 16px;margin-bottom:16px}.success{background:#e7f5ec;color:#145b2f}.error{background:#fdebea;color:#8d1b14}.empty{padding:28px;text-align:center;background:var(--paper);color:#777}.sessionRow{display:grid;grid-template-columns:2fr 1fr 1fr 2fr;padding:12px 0;border-top:1px solid var(--line);font-size:13px}@media(max-width:900px){.hero{grid-template-columns:1fr}.layout{grid-template-columns:1fr}.fields.four{grid-template-columns:1fr 1fr}.summary{position:static}.product{grid-template-columns:20px 50px 1fr}.product .price{grid-column:3;text-align:left}}`;

export const headers: HeadersFunction = (args) => boundary.headers(args);
