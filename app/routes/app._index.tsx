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
import { createCustomOrderProduct } from "../services/custom-order.server";
import { getActiveLiveVisitorCampaigns } from "../services/offer-campaign.server";
import { stopAllLiveSales } from "../services/stop-sales.server";

function number(form: FormData, key: string, fallback: number) {
  const value = Number(form.get(key));
  return Number.isFinite(value) ? value : fallback;
}

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"' && quoted && text[index + 1] === '"') { value += '"'; index += 1; }
    else if (character === '"') quoted = !quoted;
    else if (character === "," && !quoted) { row.push(value); value = ""; }
    else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(value); value = "";
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
    } else value += character;
  }
  row.push(value);
  if (row.some((cell) => cell.trim())) rows.push(row);
  return rows;
}

function parseStoreLocalDateTime(value: string, timezoneOffsetMinutes: number) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return new Date(value);
  const [, year, month, day, hour, minute] = match.map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute) + timezoneOffsetMinutes * 60_000);
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [hosts, catalog, recentSessions, offerCampaigns] = await Promise.all([
    ensureHosts(),
    loadEligibleCatalog(admin),
    prisma.liveSession.findMany({
      where: { shop: session.shop },
      include: { host: true, products: { orderBy: { position: "asc" } } },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    getActiveLiveVisitorCampaigns(session.shop),
  ]);
  return { hosts, catalog, recentSessions, offerCampaigns, shop: session.shop };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  try {
    const form = await request.formData();
    if (form.get("_intent") === "stopAllSales") {
      const stopped = await stopAllLiveSales(admin, session.shop);
      return { ok: true, message: `LIVE SALE 已全部停止：结束 ${stopped.sessions} 个场次，停用 ${stopped.campaigns} 个 $1 活动、${stopped.automaticDiscounts + stopped.codeDiscounts} 条折扣。` };
    }
    if (form.get("_intent") === "createCustomOrder") {
      const customerLabel = String(form.get("customerLabel") || "").trim();
      const itemName = String(form.get("itemName") || "").trim();
      const specifications = String(form.get("specifications") || "").trim();
      const price = number(form, "customOrderPrice", 0);
      if (!customerLabel || !itemName || !specifications || price <= 0) {
        throw new Error("请填写客户标识、定制商品名称、价格和定制参数。");
      }
      const product = await createCustomOrderProduct(admin, {
        customerLabel,
        itemName,
        specifications,
        price,
        paymentStage: String(form.get("paymentStage") || "full") as "full" | "first" | "balance",
        sku: String(form.get("customOrderSku") || "").trim() || undefined,
        imageUrl: String(form.get("imageUrl") || "").trim() || undefined,
      });
      return {
        ok: true,
        message: `${product.title} 已创建并发布到 Custom Orders。`,
        customOrderUrl: `https://${session.shop}/products/${product.handle}`,
      };
    }
    const catalog = await loadEligibleCatalog(admin);
    const start = String(form.get("startsAt") || "");
    const selectedIds = form.getAll("variantId").map(String);
    const offerCampaignId = String(form.get("offerCampaignId") || "") || undefined;
    const tierOnePrice = Math.max(0.01, number(form, "tierOnePrice", 1));
    const tierTwoPrice = Math.max(0.01, number(form, "tierTwoPrice", 2));
    if (selectedIds.length === 0) throw new Error("请至少选择一个直播商品。");
    if (offerCampaignId && tierTwoPrice <= tierOnePrice) {
      throw new Error("第二档价格必须高于第一档价格。");
    }
    const liveSession = await createLiveSession({
      shop: session.shop,
      hostId: String(form.get("hostId")),
      startsAt: start ? parseStoreLocalDateTime(start, number(form, "timezoneOffsetMinutes", 0)) : new Date(),
      durationHours: number(form, "durationHours", 8),
      rotationMinutes: number(form, "rotationMinutes", 60),
      batchSize: selectedIds.length,
      discountPercent: Math.min(70, Math.max(1, number(form, "discountPercent", 20))),
      priceCap: number(form, "priceCap", 150),
      minInventory: Math.max(1, number(form, "minInventory", 1)),
      tierOnePrice,
      tierOneSeconds: Math.max(10, number(form, "tierOneSeconds", 60)),
      tierTwoPrice,
      tierTwoSeconds: Math.max(10, number(form, "tierTwoSeconds", 300)),
      offerCampaignId,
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
  const { hosts, catalog, recentSessions, offerCampaigns, shop } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const app = useAppBridge();
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [priceCap, setPriceCap] = useState(150);
  const [minInventory, setMinInventory] = useState(1);
  const [startsAt, setStartsAt] = useState("");
  const [timezoneOffsetMinutes, setTimezoneOffsetMinutes] = useState(0);
  const [csvMessage, setCsvMessage] = useState("");
  const eligible = useMemo(() => catalog.filter((item) => item.inventory >= minInventory && item.price <= priceCap), [catalog, minInventory, priceCap]);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return eligible;
    return eligible.filter((item) => `${item.productTitle} ${item.variantTitle} ${item.sku}`.toLowerCase().includes(term));
  }, [eligible, query]);
  const selectedProducts = useMemo(() => catalog.filter((item) => selected.includes(item.variantId)), [catalog, selected]);
  const creatingCustomOrder = navigation.formData?.get("_intent") === "createCustomOrder";

  useEffect(() => {
    if (result?.message) app.toast.show(result.message, { isError: !result.ok });
  }, [app, result]);
  useEffect(() => {
    const now = new Date();
    setTimezoneOffsetMinutes(now.getTimezoneOffset());
    setStartsAt(new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  }, []);
  const toggle = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const importCsv = async (file?: File) => {
    if (!file) return;
    const rows = parseCsv(await file.text());
    if (!rows.length) return setCsvMessage("CSV 为空。");
    const header = rows[0].map((value) => value.replace(/^\uFEFF/, "").trim().toLowerCase());
    const skuIndex = header.findIndex((value) => value === "sku" || value === "variant sku");
    const values = new Set(rows.slice(skuIndex >= 0 ? 1 : 0).map((row) => (row[skuIndex >= 0 ? skuIndex : 0] || "").trim().toLowerCase()).filter(Boolean));
    const matched = catalog.filter((item) => values.has(item.sku.trim().toLowerCase())).map((item) => item.variantId);
    setSelected((current) => [...new Set([...current, ...matched])]);
    setCsvMessage(`CSV 读取 ${values.size} 个 SKU，匹配 ${matched.length} 个。`);
  };
  return (
    <s-page heading="LORVE LIVE SALE CONTROL">
      <s-button slot="primary-action" href="/app/history">查看场次记录</s-button>
      <s-button slot="secondary-actions" href="/app/offer-campaigns">$1 Offer Campaigns</s-button>
      <style>{styles}</style>
      <style>{`.selectedItem .offerToggle{display:block;width:auto;height:auto;margin-top:7px;padding:5px 8px;border-color:#bbb;border-radius:999px;font-size:11px;line-height:1.2}.selectedItem .offerToggle.active{border-color:#111;background:#111;color:#fff}`}</style>
      <style>{`.emergencyStop{display:flex;align-items:center;justify-content:space-between;gap:18px;margin-bottom:16px;padding:16px 18px;border:1px solid #e0a7a0;border-radius:10px;background:#fff4f2}.emergencyStop div{display:grid;gap:4px}.emergencyStop b{color:#7a1e12}.emergencyStop span,.csvMessage{color:#6d7175;font-size:12px}.emergencyStop button{border:0;border-radius:7px;background:#b42318;color:#fff;padding:11px 16px;font-weight:700;cursor:pointer}.emergencyStop button:disabled{opacity:.5}.csvButton{display:flex;align-items:center;margin:0;border:1px solid #c9cccf;border-radius:7px;padding:9px 12px;background:#fff;cursor:pointer;font-size:13px;white-space:nowrap}.csvButton input{position:absolute;width:1px;height:1px;opacity:0}.csvMessage{margin:-4px 0 10px}@media(max-width:700px){.emergencyStop{align-items:stretch;flex-direction:column}.toolbar{grid-template-columns:1fr 1fr!important}.toolbar .csvButton{justify-content:center}}`}</style>
      <div className="statusBar">
        <div className="connection"><i /><span>已连接</span><b>{shop}</b></div>
        <div className="metrics"><span><b>{catalog.length}</b> 个商品变体</span><span><b>{catalog.filter((v) => v.inventory > 0).length}</b> 个有库存</span></div>
      </div>
      <Form method="post" className="emergencyStop" onSubmit={(event) => { if (!window.confirm("确认立即结束所有 LIVE SALE 场次、个人报价、$1 活动及其折扣？")) event.preventDefault(); }}>
        <input type="hidden" name="_intent" value="stopAllSales" />
        <div><b>LIVE SALE 紧急停止</b><span>立即清空店面 LIVE SALE、结束倒计时，并停用全部直播及 $1 活动折扣。</span></div>
        <button type="submit" disabled={navigation.state !== "idle"}>停止 LIVE SALE · 停止一切</button>
      </Form>
      {result && <div className={result.ok ? "notice success" : "notice error"}>{result.message}</div>}
      {result && "customOrderUrl" in result && result.customOrderUrl && (
        <div className="customOrderResult"><b>专属链接已上线</b><a href={result.customOrderUrl} target="_blank" rel="noreferrer">{result.customOrderUrl}</a></div>
      )}
      <Form method="post" className="card customOrderCard">
        <input type="hidden" name="_intent" value="createCustomOrder" />
        <div className="cardHead"><div><h2>CUSTOM ORDER LINK</h2><p>为一位客户快速创建一个高客单钻石定制商品，并直接发布专属购买链接</p></div><span className="privateBadge">ONE CLIENT · ONE LINK</span></div>
        <div className="fields customOrderFields">
          <label>客户标识<input name="customerLabel" placeholder="例如 Tikida S（建议不用完整姓名）" required /></label>
          <label>定制商品名称<input name="itemName" placeholder="例如 Oval Cut Lab Grown Diamond Ear Studs" required /></label>
          <label>付款阶段<select name="paymentStage" defaultValue="full"><option value="full">全款</option><option value="first">首付款</option><option value="balance">尾款</option></select></label>
          <label>金额（USD）<input name="customOrderPrice" type="number" min="0.01" step="0.01" placeholder="2500.00" required /></label>
          <label>SKU（可选）<input name="customOrderSku" placeholder="留空自动生成" /></label>
          <label>商品主图 URL（可选）<input name="imageUrl" type="url" placeholder="https://..." /></label>
          <label className="specifications">定制参数<textarea name="specifications" rows={5} placeholder={"每行一项，例如：\nStone: 2.0ct oval lab-grown diamond\nColor / Clarity: F / VS1\nMetal: 14K yellow gold\nSetting: Four-prong"} required /></label>
        </div>
        <div className="customOrderActions"><p>商品会自动标记为 custom-order、使用独立商品模板，并发布到 Online Store。</p><button className="publish customPublish" type="submit" disabled={creatingCustomOrder}>{creatingCustomOrder ? "正在创建…" : "创建并发布专属链接"}</button></div>
      </Form>
      <Form method="post">
        <input type="hidden" name="timezoneOffsetMinutes" value={timezoneOffsetMinutes} />
        {selected.map((id) => <input key={id} type="hidden" name="variantId" value={id} />)}
        <div className="workspace">
          <main className="mainColumn">
            <section className="card">
              <div className="cardHead"><div><h2>场次设置</h2><p>选择主播并安排直播时间</p></div></div>
              <div className="fields four">
                <label>主播<select name="hostId" defaultValue={hosts[0]?.id}>{hosts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
                <label>开始时间<input name="startsAt" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.currentTarget.value)} required /></label>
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
            <section className="card">
              <div className="cardHead"><div><h2>逐访客阶梯价格</h2><p>只作用于所选 LIVE_VISITOR 活动中的全局授权 SKU</p></div><a href="/app/offer-campaigns">管理 $1 活动</a></div>
              <label style={{display:"block",marginBottom:14}}>LIVE_VISITOR 活动<select name="offerCampaignId" defaultValue=""><option value="">不启用逐访客固定价</option>{offerCampaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name} · {campaign.products.length} SKU · 最多 {campaign.maxFixedQuantity} 件</option>)}</select></label>
              <div className="fields four">
                <label>第一档价格（USD）<input name="tierOnePrice" type="number" min="0.01" step="0.01" defaultValue="1" /></label>
                <label>第一档时间（秒）<input name="tierOneSeconds" type="number" min="10" step="5" defaultValue="60" /></label>
                <label>第二档价格（USD）<input name="tierTwoPrice" type="number" min="0.01" step="0.01" defaultValue="2" /></label>
                <label>第二档时间（秒）<input name="tierTwoSeconds" type="number" min="10" step="5" defaultValue="300" /></label>
              </div>
            </section>
            <section className="card productCard">
              <div className="cardHead productHead"><div><h2>直播商品</h2><p>按商品名或 SKU 查找，选择数量不限</p></div><span className="count">已选 {selected.length}</span></div>
              <div className="toolbar"><input aria-label="搜索商品" type="search" placeholder="搜索商品名或 SKU" value={query} onChange={(e) => setQuery(e.currentTarget.value)} /><button type="button" onClick={() => setSelected((current) => [...new Set([...current, ...visible.map((item) => item.variantId)])])}>全选当前结果</button><button type="button" onClick={() => setSelected(eligible.map((item) => item.variantId))}>全选全部合规 SKU</button><label className="csvButton">CSV 批量选择<input type="file" accept=".csv,text/csv" onChange={(event) => importCsv(event.currentTarget.files?.[0])} /></label><button type="button" onClick={() => setSelected([])}>清空</button></div>
              {csvMessage && <p className="csvMessage">{csvMessage}</p>}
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
            <div className="publishArea"><div className="total"><span>发布商品</span><b>{selected.length}</b></div><button className="publish" type="submit" disabled={navigation.state !== "idle" || selected.length === 0}>{navigation.state === "submitting" ? "正在发布…" : "发布 LIVE SALE"}</button><p>发布后 LIVE SALE 页面将读取本场商品、主播和结束时间。商品后台原价不会被修改。</p></div>
          </aside>
        </div>
      </Form>
      <section className="card recent"><div className="cardHead"><div><h2>最近场次</h2><p>最近创建的直播销售场次</p></div></div>{recentSessions.length === 0 ? <div className="empty">尚无场次。</div> : recentSessions.map((session) => <div className="sessionRow" key={session.id}><b>{session.title}</b><span>{session.status}</span><span>{session.products.length} 个商品</span><span>{new Date(session.startsAt).toLocaleString()}</span></div>)}</section>
    </s-page>
  );
}

const styles = `:root{--text:#202223;--muted:#6d7175;--line:#e1e3e5;--surface:#fff;--soft:#f6f6f7;--accent:#303030}*{box-sizing:border-box}.statusBar{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:14px 16px;margin-bottom:16px;background:var(--surface);border:1px solid var(--line);border-radius:10px}.connection,.metrics{display:flex;align-items:center;gap:10px}.connection i{width:8px;height:8px;border-radius:50%;background:#29845a}.connection span,.metrics span{color:var(--muted);font-size:13px}.connection b{font-size:13px}.metrics{gap:24px}.metrics b{color:var(--text);font-size:16px}.workspace{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start}.mainColumn{min-width:0}.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:20px;margin-bottom:16px;box-shadow:0 1px 0 rgba(0,0,0,.03)}.cardHead{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:18px}.cardHead h2{font-size:16px;line-height:1.3;margin:0;color:var(--text)}.cardHead p{font-size:13px;color:var(--muted);margin:4px 0 0}.fields{display:grid;gap:14px}.fields.four{grid-template-columns:repeat(4,minmax(0,1fr))}.fields.three{grid-template-columns:repeat(3,minmax(0,1fr))}label{font-size:13px;font-weight:600;color:var(--text)}input,select,textarea{width:100%;margin-top:7px;border:1px solid #c9cccf;border-radius:7px;padding:10px 11px;background:#fff;color:var(--text);font:inherit;outline:none}textarea{resize:vertical;line-height:1.5}input:focus,select:focus,textarea:focus{border-color:#458fff;box-shadow:0 0 0 1px #458fff}.customOrderCard{border-top:4px solid #202223}.customOrderFields{grid-template-columns:1fr 1.5fr .8fr .8fr}.customOrderFields .specifications{grid-column:1/-1}.privateBadge{font-size:11px;letter-spacing:.08em;background:#f2e7c8;color:#5c4300;padding:6px 10px;border-radius:999px;white-space:nowrap}.customOrderActions{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-top:16px}.customOrderActions p{margin:0;color:var(--muted);font-size:12px}.customPublish{width:auto;min-width:210px}.customOrderResult{display:flex;align-items:center;gap:14px;padding:12px 14px;margin:-4px 0 16px;border:1px solid #aee9c7;border-radius:8px;background:#f1fcf5;font-size:13px}.customOrderResult a{overflow:hidden;text-overflow:ellipsis;color:#005bd3}.count{font-size:12px;font-weight:600;background:#eaf4ff;color:#005bd3;padding:5px 9px;border-radius:999px}.toolbar{display:grid;grid-template-columns:1fr auto auto;gap:8px;margin-bottom:12px}.toolbar input{margin:0}.toolbar button,.selectedItem button{border:1px solid #c9cccf;background:#fff;border-radius:7px;padding:9px 12px;cursor:pointer;color:var(--text)}.productList{border:1px solid var(--line);border-radius:8px;overflow:hidden;max-height:560px;overflow-y:auto}.productRow{display:grid;grid-template-columns:22px 48px minmax(0,1fr) 90px 80px;gap:12px;align-items:center;padding:10px 12px;border-bottom:1px solid var(--line);cursor:pointer;text-transform:none;letter-spacing:0}.productRow:last-child{border-bottom:0}.productRow:hover{background:#fafafa}.productRow.selected{background:#f1f7fe}.productRow input{width:16px;height:16px;margin:0}.thumb,.miniThumb{background:var(--soft);border-radius:6px;overflow:hidden;display:grid;place-items:center}.thumb{width:48px;height:48px;font-size:9px}.thumb img,.miniThumb img{width:100%;height:100%;object-fit:cover}.productInfo{min-width:0}.productInfo b,.selectedItem b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px}.productInfo small,.selectedItem small{display:block;color:var(--muted);font-weight:400;margin-top:3px}.stock,.price{font-size:13px;text-align:right;font-weight:500}.selectionPanel{position:sticky;top:16px;padding:0;overflow:hidden}.selectionPanel .cardHead{padding:20px 20px 0}.selectedList{max-height:460px;overflow-y:auto;padding:0 12px}.selectionEmpty{color:var(--muted);font-size:13px;text-align:center;padding:42px 12px}.selectedItem{display:grid;grid-template-columns:40px minmax(0,1fr) 32px;gap:10px;align-items:center;padding:10px 8px;border-top:1px solid var(--line)}.miniThumb{width:40px;height:40px}.selectedItem button{font-size:20px;padding:0;width:30px;height:30px;line-height:1}.publishArea{border-top:1px solid var(--line);background:var(--soft);padding:16px 20px}.total{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;font-size:13px}.total b{font-size:18px}.publish{width:100%;border:0;border-radius:7px;background:var(--accent);color:#fff;padding:12px 16px;font-weight:650;cursor:pointer}.publish:disabled{opacity:.45;cursor:not-allowed}.publishArea p{font-size:11px;line-height:1.45;color:var(--muted);margin:12px 0 0}.notice{padding:12px 14px;margin-bottom:16px;border-radius:8px;font-size:13px}.success{background:#e9f6ee;color:#0c5132}.error{background:#fff0f0;color:#8e1f0b}.empty{padding:36px;text-align:center;background:var(--soft);color:var(--muted);font-size:13px;border-radius:8px}.recent{margin-top:4px}.sessionRow{display:grid;grid-template-columns:2fr 1fr 1fr 2fr;gap:16px;padding:12px 0;border-top:1px solid var(--line);font-size:13px;color:var(--muted)}.sessionRow b{color:var(--text)}@media(max-width:1050px){.workspace{grid-template-columns:1fr}.selectionPanel{position:static}.fields.four{grid-template-columns:repeat(2,1fr)}.customOrderFields{grid-template-columns:1fr 1fr}}@media(max-width:700px){.statusBar,.metrics{align-items:flex-start}.statusBar{flex-direction:column}.fields.four,.fields.three,.customOrderFields{grid-template-columns:1fr}.customOrderFields .specifications{grid-column:auto}.customOrderActions{align-items:stretch;flex-direction:column}.customPublish{width:100%}.toolbar{grid-template-columns:1fr 1fr}.toolbar input{grid-column:1/-1}.productRow{grid-template-columns:22px 44px 1fr}.stock,.price{grid-column:3;text-align:left}.metrics{flex-wrap:wrap}}`;

export const headers: HeadersFunction = (args) => boundary.headers(args);
