# HyperQuant Lab — Hyperliquid 量化调研、回测与 Testnet 验证工作台

HyperQuant Lab 是面向 Hyperliquid L1 链上订单簿（CLOB）生态的量化研究与工程验证工作台，涵盖资金费率周期分析、跨币种期现价差相关性矩阵、订单簿深度与滑点建模、多策略回测/参数灵敏度与自动寻优，以及 Testnet 链上实盘/自动套利验证控制台。

> **风险与合规边界**：调研、行情扫描与回测只读取 Hyperliquid 公开 Info API（支持顶部全局切换 `Testnet` / `Mainnet`）。可选的链上交易与自动套利接口会在**服务端**用仅具下单权限的 API Agent 私钥签名（主钱包私钥永不接触），默认关闭，必须显式配置 `TRADING_API_TOKEN` 才启用；其中 **Mainnet 实盘下单与自动套利额外受 `ALLOW_MAINNET_TRADING=true` 门禁保护**（默认关闭，未开启时 Mainnet 仅限只读查询）。回测基于历史数据，**不构成投资建议，也无法保证任何策略盈利**；做市/网格回测是带经验系数的近似模型，不是订单级撮合仿真。

## 架构概览

- **前端 SPA（React 19 + TypeScript + Tailwind CSS v4 + Vite 8）**：
  - 路由级 `React.lazy` 按需分包，聚焦 3 个交易员工作流视图：`市场扫描`（默认首页，全站实时 KPI、永续费率排行、期现套利对、L2 盘口深度、周期与基差相关性分析及一键深度评测）、`策略回测`（`收益与净值` / `风控与强平` / `寻优与诊断` 三视角分栏 + 折叠式深度冲击与压力测试）、`链上作战`（六维链上作战台：统一鉴权栏、一键扫描、服务端定时扫描/自动套利、三策略+强平深度评测、可调规模 ALO/双腿布局、实时仓位与保证金熔断、服务端 Webhook 通知）。
- **后端代理与风控层（`server.ts` / Express）**：
  - **指数退避重试**：上游 Hyperliquid Info API 遇到 `429 / 5xx / 超时` 自动执行带随机抖动的指数退避重试，非重试 `4xx` 快速失败。
  - **并发合并（Singleflight）与缓存回退（Stale-While-Error）**：防止多用户并发刷新触发 Hyperliquid 1200 weight/min 限流，并在上游短暂异常时优雅降级至主网近期缓存或离线基准快照。
  - **单 IP 限流与安全响应头**：默认 API `120 req/min`、AI 诊断 `12 req/min`；强制注入 `X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy` 及生产环境 `HSTS`。
  - **实时健康探针与性能指标**：`GET /api/health` 输出进程运行时间、内存 RSS、缓存水位、滚动窗口 `P50 / P95 / Max` 响应延迟、`429 / 5xx` 计数及上游重试/降级次数。

## 本地开发与验证

```bash
# 1. 安装依赖（仓库只提交 bun.lock）
bun install --frozen-lockfile

# 2. 启动全栈开发服务（监听 http://localhost:3000）
npm run dev

# 3. 运行全套量化引擎与服务端防线单元测试
npm test

# 4. TypeScript 静态类型检查与生产打包
npm run lint
npm run build

# 5. 启动生产服务（启用 Testnet 交易接口前需配置 TRADING_API_TOKEN）
NODE_ENV=production npm start
```

### 交易接口的安全边界

- `testnet-smoke`、`testnet-arb/execute`、`testnet-arb/flatten`、`testnet-account`、`testnet-arb/scan`、`testnet-arb/auto/*`
  默认全部关闭（503），且支持 `network=testnet|mainnet` 参数。配置 `TRADING_API_TOKEN` 后，需在请求头带 `Authorization: Bearer <token>`，
  并在「链上交易」面板填入同一令牌。
- Mainnet 写入门禁：`ALLOW_MAINNET_TRADING` 默认关闭；未显式设为 `true` 时，任何发往 `network=mainnet` 的下单、平仓、收割或自动套利请求均直接返回 `403`。
- 所有写操作额外校验 `Origin` / `Sec-Fetch-Site`，跨站请求直接 403；因此外部网页无法借浏览器触发撤单平仓。
- 单 IP 限流使用 Express 的 `req.ip`；默认不信任 `X-Forwarded-For`。仅当部署在恰好一层可信代理后时，
  才设置 `TRUST_PROXY_HOPS=1`。
- 所有下单/撤单/平仓/收割事件（含失败）都会输出一行 JSON 审计日志；设置 `TRADING_AUDIT_LOG=<path>`
  后同时追加写入该文件。
- 服务端消息通知：配置 `ALERT_WEBHOOK_URL`（自动识别 Telegram / 飞书 / Slack / 通用 Webhook，Telegram 另配 `ALERT_TELEGRAM_CHAT_ID`），可在「链上交易 → 消息通知」面板开关高优机会推送、布局回执、风控熔断告警并在线发送测试通知。Webhook 地址永不回传前端。

## 生产监控接入建议

- **存活与性能探针**：配置云端 Uptime Check 每 60 秒探测 `GET /api/health`，断言 HTTP `200` 且 `ok === true`。
- **告警阈值基线**：
  - `metrics.p95LatencyMs > 800` 持续 3 分钟 → 触发性能预警
  - `metrics.error5xxCount` 5 分钟内 > 5 → 触发服务异常告警
  - `metrics.upstreamFallbacks` 持续增长 → 排查出口网络或 Hyperliquid 节点状态
- 完整上线门禁与应急停机流程请参阅 [`RUNBOOK.md`](./RUNBOOK.md)。
