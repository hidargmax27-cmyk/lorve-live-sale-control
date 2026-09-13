# LORVE Live Sale Control

一个嵌入 Shopify Admin 的直播特价控制台。运营人员按主播创建 8 小时场次，人工锁定主推 SKU；系统只在设定的库存、价格和高价品比例内补足 5–10 件商品，并定时刷新首页 `LIVE SALE` 区块。

## 已实现

- 主播维度：Tyra、Momo、Iris、Sage，首次打开自动初始化。
- Shopify 商品同步：读取 ACTIVE 商品、variant、SKU、价格、库存和主图。
- 人工优先：人工勾选的 SKU 被锁定，不会在轮换中被系统替换。
- 辅助选品：剔除零库存、超过价格上限和重复 SKU；按库存与价格评分补足，高价品最多占 20%。
- 场次控制：开始时间、持续时间、轮换间隔、每批件数、折扣率、价格上限和最低库存。
- 首页区块：主播名、LIVE 状态、精确倒计时、5–10 张 Shopify 商品卡和加购入口。
- 折扣 Function：只对当前入选的 variant 应用场次折扣，不改商品后台原价。
- 审计记录：保存每次轮换的 variant ID、触发原因和时间。
- 定时接口：`POST /api/cron/rotate`，Bearer Token 校验。

## 数据流

1. Dashboard 从 Shopify Admin GraphQL 读取真实商品数据。
2. 运营锁定主播主推款，算法在规则范围内补足。
3. 应用保存场次和轮换记录，并把当前公开场次写入 app-owned metaobject。
4. Theme App Extension 从 metaobject 渲染首页商品和倒计时。
5. Discount Function 从自动折扣 metafield 读取 variant 白名单，在购物车结算时打折。
6. Cron 到期后重新检查实时库存并轮换；8 小时结束后停止更新，前端倒计时归零即隐藏。

## 本地运行

要求 Node.js 20.19+ / 22.12+、Shopify CLI 4、Rust（仅构建 Function）。

```bash
cp .env.example .env
npm install
npm run setup
shopify app dev --store rsev4y-ig.myshopify.com
```

不要把 `.env`、Client Secret、offline access token 或数据库上传 GitHub。

## Shopify 权限

```text
read_products
read_inventory
read_locations
read_metaobjects
write_metaobjects
read_discounts
write_discounts
read_orders
```

当前配置没有客户、订单写入、主题写入或库存写入权限。权限发生变化后，商店需要重新批准。

## 首次部署顺序

Dashboard 已按 Cloudflare Workers + D1 部署设计，`wrangler.jsonc` 包含 D1 绑定和每 5 分钟一次的 Cron Trigger。

1. 执行 `npm install`。
2. 登录 Cloudflare：`npx wrangler login`。
3. 创建或绑定 D1，并运行 `npm run db:migrate:remote`。
4. 用 `npx wrangler secret bulk` 或 Cloudflare Dashboard 配置 `.env.example` 中的 Shopify 变量；不要把真实值提交到 Git。
5. 执行 `npm run deploy` 部署 Dashboard。
6. 在 Shopify App 后台把 App URL 和 OAuth redirect URL 设置为 `shopify.app.toml` 中的 Cloudflare HTTPS 地址。
7. 由你在确认扩展版本后执行 `npm run deploy:shopify`。本代码包不会自动发布 Shopify Function 或 Theme App Extension。
8. 从 Shopify App 后台复制 `live-sale-discount` 的 Function GID，配置 `SHOPIFY_DISCOUNT_FUNCTION_ID`。
9. 重新安装/批准应用权限，并在 Online Store → Customize → 首页添加 `LORVE Live Sale` app block。

Cloudflare Cron 已直接调用受 Bearer Token 保护的定时接口；GitHub Actions 文件仅作为可选的外部调度备份。手工测试命令：

```bash
curl -X POST https://YOUR_APP/api/cron/rotate \
  -H "Authorization: Bearer YOUR_CRON_SECRET"
```

## 当前店铺数据注意事项

接入验证时店铺只有 3 个 ACTIVE 商品，其中 2 个总库存为 0；按“零库存必须剔除”的规则，目前只有 1 个商品可进入自动选品池。因此代码会正常拒绝无法补足的场次，待至少 5 个符合规则的在库 SKU 后即可形成完整批次。

## 生产建议

- 生产数据使用 Cloudflare D1；本地 `DATABASE_URL=file:./dev.sqlite` 仅供 Prisma CLI 和本地开发。
- Cron 必须由受控调度器调用；不要把 `CRON_SECRET` 放在浏览器端。
- TikTok 商品卡置顶不在此版本范围。后续接 TikTok Shop 时，应以本系统的 `LiveSession` 和 `LiveProduct` 作为唯一直播选品源。
