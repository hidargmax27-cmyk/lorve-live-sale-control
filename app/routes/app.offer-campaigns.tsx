import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { loadEligibleCatalog } from "../services/catalog.server";
import { saveOfferCampaign, syncOfferProductPool } from "../services/offer-campaign.server";
import { syncOfferCampaignDiscount } from "../services/campaign-discount.server";
import { syncFirstOrderCampaignStorefront } from "../services/offer-campaign-storefront.server";

const CAMPAIGN_TYPES = ["LIVE_VISITOR", "FIRST_ORDER", "MEMBER_DAY"] as const;
const STORE_TIMEZONE_OFFSET_MINUTES = 8 * 60;
type CampaignType = (typeof CAMPAIGN_TYPES)[number];

const number = (form: FormData, key: string, fallback: number) => {
  const value = Number(form.get(key));
  return Number.isFinite(value) ? value : fallback;
};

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

function csvSkuSet(text: string) {
  const rows = parseCsv(text);
  if (!rows.length) return new Set<string>();
  const header = rows[0].map((value) => value.replace(/^\uFEFF/, "").trim().toLowerCase());
  const skuIndex = header.findIndex((value) => value === "sku" || value === "variant sku");
  return new Set(rows.slice(skuIndex >= 0 ? 1 : 0).map((row) => (row[skuIndex >= 0 ? skuIndex : 0] || "").trim().toLowerCase()).filter(Boolean));
}

const storeDate = (form: FormData, key: string) => {
  const raw = String(form.get(key));
  const utcLike = new Date(`${raw}:00.000Z`);
  return new Date(utcLike.getTime() - STORE_TIMEZONE_OFFSET_MINUTES * 60_000);
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  await syncFirstOrderCampaignStorefront(admin, session.shop);
  const [catalog, policies, campaigns] = await Promise.all([
    loadEligibleCatalog(admin),
    prisma.offerProductPolicy.findMany({ where: { shop: session.shop, oneDollarEligible: true } }),
    prisma.offerCampaign.findMany({
      where: { shop: session.shop },
      include: { products: { include: { policy: true }, orderBy: { position: "asc" } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const edit = campaigns.find((campaign) => campaign.id === url.searchParams.get("campaign")) ?? null;
  return { catalog, policies, campaigns, edit };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  try {
    const form = await request.formData();
    const intent = String(form.get("_intent"));
    if (intent === "savePool") {
      const catalog = await loadEligibleCatalog(admin);
      await syncOfferProductPool(session.shop, catalog, form.getAll("poolVariantId").map(String));
      return { ok: true, message: "$1 Product Pool 已保存。未勾选 SKU 不能进入任何 $1 活动。" };
    }
    if (intent === "toggleCampaign") {
      const id = String(form.get("campaignId"));
      const campaign = await prisma.offerCampaign.findFirstOrThrow({ where: { id, shop: session.shop }, include: { products: true } });
      if (!campaign.enabled && campaign.products.length === 0) throw new Error("没有 SKU 的活动不能启用。");
      await prisma.offerCampaign.update({ where: { id }, data: { enabled: !campaign.enabled } });
      await syncOfferCampaignDiscount(admin, session.shop, id);
      await syncFirstOrderCampaignStorefront(admin, session.shop);
      return { ok: true, message: campaign.enabled ? "活动已停用。" : "活动已启用。" };
    }
    const type = String(form.get("type")) as CampaignType;
    const savedCampaign = await saveOfferCampaign({
      id: String(form.get("campaignId") || "") || undefined,
      shop: session.shop,
      name: String(form.get("name") || ""),
      type,
      enabled: form.get("enabled") === "on",
      startsAt: storeDate(form, "startsAt"),
      endsAt: storeDate(form, "endsAt"),
      fixedPrice: number(form, "fixedPrice", 1),
      maxFixedQuantity: Math.floor(number(form, "maxFixedQuantity", 1)),
      discountPercent: Math.floor(number(form, "discountPercent", 20)),
      customerTag: String(form.get("customerTag") || ""),
      variantIds: form.getAll("campaignVariantId").map(String),
    });
    await syncOfferCampaignDiscount(admin, session.shop, savedCampaign.id);
    await syncFirstOrderCampaignStorefront(admin, session.shop);
    return { ok: true, message: "活动已保存；SKU 全部通过全局 $1 商品池校验。" };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "保存失败" };
  }
};

function localInput(date?: string | Date) {
  if (!date) return "";
  const value = new Date(date);
  return new Date(value.getTime() + STORE_TIMEZONE_OFFSET_MINUTES * 60_000).toISOString().slice(0, 16);
}

export default function OfferCampaigns() {
  const { catalog, policies, campaigns, edit } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const [, setSearchParams] = useSearchParams();
  const [poolQuery, setPoolQuery] = useState("");
  const [campaignQuery, setCampaignQuery] = useState("");
  const [poolSelected, setPoolSelected] = useState(() => policies.map((policy) => policy.shopifyVariantId));
  const [campaignSelected, setCampaignSelected] = useState(() => edit?.products.map((item) => item.policy.shopifyVariantId) ?? []);
  const [csvMessage, setCsvMessage] = useState("");
  useEffect(() => {
    setCampaignSelected(edit?.products.map((item) => item.policy.shopifyVariantId) ?? []);
  }, [edit?.id]);
  const poolIds = new Set(policies.map((policy) => policy.shopifyVariantId));
  const poolCatalog = catalog.filter((item) => poolIds.has(item.variantId));
  const filteredCatalog = useMemo(() => catalog.filter((item) => `${item.productTitle} ${item.variantTitle} ${item.sku}`.toLowerCase().includes(poolQuery.toLowerCase())), [catalog, poolQuery]);
  const filteredPool = useMemo(() => poolCatalog.filter((item) => `${item.productTitle} ${item.variantTitle} ${item.sku}`.toLowerCase().includes(campaignQuery.toLowerCase())), [poolCatalog, campaignQuery]);
  const now = new Date();
  const later = new Date(now.getTime() + 7 * 86400_000);
  const importSkus = async (file: File | undefined, source: typeof catalog, setter: typeof setPoolSelected) => {
    if (!file) return;
    const skus = csvSkuSet(await file.text());
    const matches = source.filter((item) => skus.has(item.sku.trim().toLowerCase())).map((item) => item.variantId);
    setter((current) => [...new Set([...current, ...matches])]);
    setCsvMessage(`CSV 读取 ${skus.size} 个 SKU，匹配 ${matches.length} 个。`);
  };
  return <s-page heading="$1 OFFER CAMPAIGNS">
    <s-button slot="primary-action" href="/app">返回 LIVE SALE CONTROL</s-button>
    <style>{styles}</style>
    {result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>}
    <s-section heading="规则边界">
      <s-paragraph>只有先进入全局 $1 Product Pool 的 SKU，才能被 LIVE_VISITOR、FIRST_ORDER 或 MEMBER_DAY 活动选中。默认拒绝，普通折扣不受影响。</s-paragraph>
    </s-section>
    <s-section heading="$1 Product Pool">
      <Form method="post">
        <input type="hidden" name="_intent" value="savePool" />
        {poolSelected.map((id) => <input key={id} type="hidden" name="poolVariantId" value={id} />)}
        <div className="toolbar"><input type="search" placeholder="按商品名或 SKU 搜索" value={poolQuery} onChange={(e) => setPoolQuery(e.currentTarget.value)} /><button type="button" onClick={() => setPoolSelected(catalog.map((item) => item.variantId))}>全选全部 SKU</button><label className="csvButton">CSV 批量导入<input type="file" accept=".csv,text/csv" onChange={(event) => importSkus(event.currentTarget.files?.[0], catalog, setPoolSelected)} /></label><button type="button" onClick={() => setPoolSelected([])}>清空</button><b>{poolSelected.length} 个已选 SKU</b></div>
        {csvMessage && <p className="csvMessage">{csvMessage}</p>}
        <div className="skuList">{filteredCatalog.map((item) => <label key={item.variantId} className="skuRow"><input type="checkbox" checked={poolSelected.includes(item.variantId)} onChange={() => setPoolSelected((current) => current.includes(item.variantId) ? current.filter((id) => id !== item.variantId) : [...current, item.variantId])} /><span><b>{item.productTitle}</b><small>{item.variantTitle} · SKU {item.sku}</small></span><span>${item.price.toFixed(2)}</span><span>{item.inventory} 件库存</span></label>)}</div>
        <button className="primary" type="submit">保存全局 $1 商品池</button>
      </Form>
    </s-section>
    <s-section heading={edit ? `编辑活动：${edit.name}` : "新建 $1 活动"}>
      <Form method="post" key={edit?.id ?? "new"}>
        <input type="hidden" name="_intent" value="saveCampaign" />
        {edit && <input type="hidden" name="campaignId" value={edit.id} />}
        {campaignSelected.map((id) => <input key={id} type="hidden" name="campaignVariantId" value={id} />)}
        <div className="formGrid">
          <label>活动名称<input name="name" defaultValue={edit?.name ?? ""} required /></label>
          <label>活动类型<select name="type" defaultValue={edit?.type ?? "LIVE_VISITOR"}>{CAMPAIGN_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
          <label>开始时间（中国标准时间）<input name="startsAt" type="datetime-local" defaultValue={localInput(edit?.startsAt ?? now)} required /></label>
          <label>结束时间（中国标准时间）<input name="endsAt" type="datetime-local" defaultValue={localInput(edit?.endsAt ?? later)} required /></label>
          <label>固定价格（USD）<input name="fixedPrice" type="number" min="0.01" step="0.01" defaultValue={edit?.fixedPrice ?? 1} /></label>
          <label>$1 商品数量限制<input name="maxFixedQuantity" type="number" min="1" step="1" defaultValue={edit?.maxFixedQuantity ?? 1} /></label>
          <label>普通折扣比例（%）<input name="discountPercent" type="number" min="0" max="100" defaultValue={edit?.discountPercent ?? 20} /></label>
          <label>会员标签（仅 MEMBER_DAY）<input name="customerTag" defaultValue={edit?.customerTag ?? ""} placeholder="例如 LORVE_MEMBER" /></label>
          <label className="enabled"><input name="enabled" type="checkbox" defaultChecked={edit?.enabled ?? false} /> 保存后立即启用</label>
        </div>
        <div className="eligibility"><b>顾客资格</b><span>LIVE_VISITOR：从直播入口启动个人倒计时；FIRST_ORDER：已登录且历史订单数为 0；MEMBER_DAY：已登录且拥有上方指定会员标签，并处于活动时间内。</span></div>
        <div className="toolbar"><input type="search" placeholder="只搜索已获全局授权的 SKU" value={campaignQuery} onChange={(e) => setCampaignQuery(e.currentTarget.value)} /><button type="button" onClick={() => setCampaignSelected(poolCatalog.map((item) => item.variantId))}>全选商品池</button><label className="csvButton">CSV 批量导入<input type="file" accept=".csv,text/csv" onChange={(event) => importSkus(event.currentTarget.files?.[0], poolCatalog, setCampaignSelected)} /></label><button type="button" onClick={() => setCampaignSelected([])}>清空</button><b>可选 {poolCatalog.length} 个</b></div>
        <div className="skuList campaignList">{filteredPool.length ? filteredPool.map((item) => <label key={item.variantId} className="skuRow"><input type="checkbox" checked={campaignSelected.includes(item.variantId)} onChange={() => setCampaignSelected((current) => current.includes(item.variantId) ? current.filter((id) => id !== item.variantId) : [...current, item.variantId])} /><span><b>{item.productTitle}</b><small>{item.variantTitle} · SKU {item.sku}</small></span><span>${item.price.toFixed(2)}</span><span>{item.inventory} 件库存</span></label>) : <p>商品池为空，请先在上方授权 SKU。</p>}</div>
        <div className="actions"><button className="primary" type="submit">{edit ? "保存活动修改" : "创建活动"}</button>{edit && <button type="button" onClick={() => setSearchParams({})}>取消编辑</button>}</div>
      </Form>
    </s-section>
    <s-section heading="现有活动">
      <div className="campaigns">{campaigns.map((campaign) => <div className="campaign" key={campaign.id}><div><b>{campaign.name}</b><small>{campaign.type} · {campaign.products.length} SKU · 最多 {campaign.maxFixedQuantity} 件固定价</small></div><span className={campaign.enabled ? "on" : "off"}>{campaign.enabled ? "ENABLED" : "DISABLED"}</span><a href={`?campaign=${campaign.id}`}>编辑</a><Form method="post"><input type="hidden" name="_intent" value="toggleCampaign" /><input type="hidden" name="campaignId" value={campaign.id} /><button type="submit">{campaign.enabled ? "停用" : "启用"}</button></Form></div>)}</div>
    </s-section>
  </s-page>;
}

const styles = `*{box-sizing:border-box}.toolbar{display:flex;align-items:center;gap:10px;margin:12px 0}.toolbar input[type=search]{flex:1}.toolbar button,.csvButton{margin:0;padding:9px 12px;border:1px solid #bbb;border-radius:7px;background:#fff;color:#202223;font:inherit;font-size:12px;white-space:nowrap;cursor:pointer}.csvButton input{position:absolute;width:1px;height:1px;opacity:0}.csvMessage{margin:-4px 0 10px;color:#6d7175;font-size:12px}.skuList{border:1px solid #ddd;border-radius:8px;max-height:380px;overflow:auto;margin-bottom:14px}.skuRow{display:grid;grid-template-columns:24px minmax(0,1fr) 90px 90px;gap:12px;align-items:center;padding:10px 12px;border-bottom:1px solid #eee}.skuRow:last-child{border:0}.skuRow input{width:16px;height:16px;margin:0}.skuRow small{display:block;color:#6d7175;margin-top:3px}.formGrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}.formGrid label{font-weight:600;font-size:13px}.formGrid input,.formGrid select,.toolbar input[type=search]{width:100%;margin-top:6px;padding:10px;border:1px solid #bbb;border-radius:7px;background:white}.formGrid .enabled{display:flex;gap:8px;align-items:center}.formGrid .enabled input{width:16px;margin:0}.eligibility{display:grid;gap:4px;margin:14px 0;padding:12px;border-radius:7px;background:#f6f6f7;font-size:13px}.eligibility span{color:#6d7175}.primary{background:#303030;color:#fff;border:0;border-radius:7px;padding:11px 16px;font-weight:650}.actions{display:flex;gap:10px}.actions button{padding:11px 16px;border:1px solid #bbb;border-radius:7px}.campaign{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:16px;align-items:center;padding:12px 0;border-bottom:1px solid #ddd}.campaign small{display:block;color:#6d7175;margin-top:4px}.campaign .on{color:#0c5132}.campaign .off{color:#6d7175}.campaign button{padding:7px 10px}@media(max-width:900px){.formGrid{grid-template-columns:1fr 1fr}.toolbar{flex-wrap:wrap}.toolbar input[type=search]{flex-basis:100%}}@media(max-width:600px){.formGrid{grid-template-columns:1fr}.skuRow{grid-template-columns:24px 1fr}.skuRow>span:nth-last-child(-n+2){grid-column:2}.campaign{grid-template-columns:1fr auto}.campaign form{grid-column:2}}`;
