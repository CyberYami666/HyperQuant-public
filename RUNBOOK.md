# HyperQuant Lab 生产上线与应急处置 Runbook

本手册用于规范 HyperQuant Lab Web 工作台与 Hyperliquid 实盘交易 Bot 的上线放行、灰度爬坡、故障排查及紧急停机平仓操作。

---

## 一、上线前强制门禁（P0 Gate）

在切入主网真实资金前，以下 6 项 P0 检查必须全部达成：

1. **Web 服务体检通过**：`GET /api/health` 返回 `ok: true`，`P95 < 800ms`，`npm run lint`、`npm run build` 及 `src/quant/*.test.ts`、`src/server/*.test.ts` 全部通过。
2. **密钥权限隔离**：主钱包私钥离线冷存；交易服务器仅注入无提现权限的 Hyperliquid **API Agent Wallet** 私钥（通过受控 Secrets/KMS 注入，严禁写入 Git）。若启用 Testnet 交易验证接口，必须同时配置 `TRADING_API_TOKEN`（未配置时接口默认 503），并确认部署在可信代理后时 `TRUST_PROXY_HOPS` 与实际跳数一致。
3. **Post-Only (ALO) 保护**：`usePostOnly = true`，确保挂单不会因盘口瞬时滑点降级为 Taker 吃单。
4. **Dead-Man Switch 实测**：在 Testnet 人工断开 Bot 网络或 `kill -9` 进程，确认 `scheduleCancel` 倒计时结束后链上未成交挂单自动清零。
5. **Testnet 连续试跑 >= 72 小时**：核对逐小时资金费率入账、实际滑点与回测偏差（要求滑点偏差 <= 1.5 bps，无未捕获异常退出），并登记到应用内「上线清单 → Testnet 策略验证记录台账」。
6. **告警通道联调**：配置 `ALERT_WEBHOOK_URL`（Telegram/Slack/飞书），人工触发一次测试告警确认手机端 10 秒内收到推送。

---

## 二、主网分阶段灰度（Canary Rollout）

| 阶段 | 资金比例 | 杠杆上限 | 观察周期 | 晋级条件 |
| :--- | :--- | :--- | :--- | :--- |
| Phase 0: Testnet | 测试币 | <= 2x | >= 72h | 0 异常宕机、断网撤单通过、费率记账核对一致 |
| Phase 1: 主网微仓 | 总本金 5% | <= 2x | >= 48h（48 个费率周期） | 实际净收益与回测偏差 < 2%、双腿 Delta 偏移 < 3% |
| Phase 2: 谨慎扩仓 | 总本金 20% | <= 2x | >= 7 天 | 经历至少一次大盘 5%+ 波动，熔断逻辑无误触/漏触 |
| Phase 3: 常规运行 | 按风控上限 | <= 3x | 持续监控 | 每日核对净值回撤、保证金率与 API 速率配额 |

---

## 三、紧急停机与手动平仓 SOP（Kill-Switch）

当出现以下任一情况时，**立即执行停机**：
- 24 小时净值回撤触及 **3%** 或账户保证金占用率超过 **65%**；
- 期现套利出现**单腿成交 / Delta 偏移 > 5%** 且自动补单失败；
- 资金费率持续转负超过 6 小时且平仓失败；
- 出现 Hyperliquid API 连续 5xx 超时或链上异常拥堵。

### 处置步骤（必须在 2 分钟内完成）

1. **停止 Bot 进程**：使用 `systemctl stop hyperquant-bot` 或 `docker compose down`，避免脚本继续挂新单。
2. **等待或主动全撤单**：确认 `scheduleCancel` 生效；如急需即时撤单，在 Hyperliquid Web 交易端点击 **Cancel All Orders**。
3. **核对并平齐净敞口（Flatten Delta）**：
   - **期现套利**：检查现货持仓与永续空单数量是否一致；使用 `Reduce-Only` 市价/IOC 优先平掉永续腿，同时卖出等量现货腿，避免留存单边裸敞口。
   - **做市 / 网格**：使用 `Reduce-Only` 分批平掉残留库存至 `szi = 0`。
4. **吊销受损密钥（仅密钥疑似泄露时）**：立即在 Hyperliquid 官网撤销对应 API Agent 授权。
5. **复盘留档**：导出日志与链上成交记录，查明根因并在 Testnet 回归验证前禁止重启主网 Bot。

---

## 四、Web 工作台版本回滚

1. 在云托管平台将流量切换回上一个已验证的健康镜像版本（Revision）。
2. 验证 `/api/health` 返回 `200 OK` 且 `metrics.error5xxCount === 0`。
3. 通知相关人员并在「上线就绪检查清单」记录故障项。
