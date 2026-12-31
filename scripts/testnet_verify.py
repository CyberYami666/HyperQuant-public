"""
Hyperliquid Testnet 实盘联调与冒烟验收脚本 (Step-by-Step Smoke Test)

依赖安装:
  pip install hyperliquid-python-sdk eth-account python-dotenv requests

用法:
  1) 仅只读探测单币种 Testnet 行情、现货 @index 映射与下单精度（无需私钥）:
     python3 scripts/testnet_verify.py --coin ETH --dry-run

  2) 批量审计核心 8 币种在 Testnet 的永续/现货流动性与合约参数:
     python3 scripts/testnet_verify.py --verify-all --dry-run

  3) 真实 Testnet 签名下单 + ALO 挂单校验 + scheduleCancel 探测 + 自动撤单:
     在 .env 配置 HL_MAIN_ADDRESS 与 HL_AGENT_PRIVATE_KEY 后运行:
     python3 scripts/testnet_verify.py --coin ETH --smoke-order
"""
import argparse
import json
import os
import time
import urllib.request
from datetime import datetime, timezone

TESTNET_INFO_URL = "https://api.hyperliquid-testnet.xyz/info"


def format_hl_px(px: float, sz_decimals: int, is_spot: bool = False) -> float:
    if px <= 0:
        return 0.0
    if float(px).is_integer():
        return float(int(px))
    max_decimals = max(0, (8 if is_spot else 6) - max(0, sz_decimals))
    sig = float(f"{px:.5g}")
    return round(sig, max_decimals)


def post_info(payload: dict) -> dict | list:
    req = urllib.request.Request(
        TESTNET_INFO_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        return json.loads(resp.read().decode("utf-8"))


def inspect_testnet_market(coin: str, meta=None, ctxs=None, spot_meta=None, spot_ctxs=None) -> dict:
    if meta is None or ctxs is None:
        meta, ctxs = post_info({"type": "metaAndAssetCtxs"})
    if spot_meta is None or spot_ctxs is None:
        spot_meta, spot_ctxs = post_info({"type": "spotMetaAndAssetCtxs"})

    idx = next((i for i, u in enumerate(meta["universe"]) if u["name"] == coin and not u.get("isDelisted")), -1)
    if idx < 0:
        raise ValueError(f"Testnet 未找到永续合约标的: {coin}")
    u = meta["universe"][idx]
    c = ctxs[idx]
    book = post_info({"type": "l2Book", "coin": coin})
    best_bid = float(book["levels"][0][0]["px"]) if book.get("levels") and book["levels"][0] else 0.0
    best_ask = float(book["levels"][1][0]["px"]) if book.get("levels") and book["levels"][1] else 0.0
    mid_px = (best_bid + best_ask) / 2.0 if best_bid > 0 and best_ask > 0 else float(c["markPx"])
    spread_bps = ((best_ask - best_bid) / mid_px) * 10000.0 if mid_px > 0 and best_bid > 0 else 0.0
    funding_apr = float(c["funding"]) * 24 * 365 * 100

    # Resolve @index Spot pair
    tokens = {t["index"]: t for t in spot_meta.get("tokens", [])}
    candidates = {coin, f"U{coin}"}
    spot_info = None
    for i, sp in enumerate(spot_meta.get("universe", [])):
        t_list = sp.get("tokens", [])
        if len(t_list) < 2:
            continue
        base = tokens.get(t_list[0], {})
        quote = tokens.get(t_list[1], {})
        if quote.get("name") == "USDC" and base.get("name") in candidates:
            sctx = spot_ctxs[i] if i < len(spot_ctxs) else {}
            spot_info = {
                "spotDisplayPair": f"{base['name']}/USDC",
                "spotApiName": sp["name"],
                "spotAssetId": 10000 + int(sp["index"]),
                "spotMidPx": float(sctx.get("midPx") or 0),
                "spotDayNtlVlmUsd": round(float(sctx.get("dayNtlVlm") or 0), 2),
            }
            break

    ref_px = best_bid * 0.92 if best_bid > 0 else float(c["markPx"]) * 0.92
    sample_px = format_hl_px(ref_px, int(u["szDecimals"]), is_spot=False)
    sample_sz = round(max(15.0 / max(sample_px, 1e-9), 10 ** (-u["szDecimals"])), u["szDecimals"])

    return {
        "coin": coin,
        "assetIndex": idx,
        "szDecimals": u["szDecimals"],
        "maxLeverage": u["maxLeverage"],
        "markPx": float(c["markPx"]),
        "bestBid": best_bid,
        "bestAsk": best_ask,
        "spreadBps": round(spread_bps, 2),
        "fundingAprPct": round(funding_apr, 2),
        "dayNtlVlmUsd": round(float(c["dayNtlVlm"]), 2),
        "sampleSafeOrder": {"limitPx": sample_px, "sz": sample_sz},
        "spot": spot_info,
    }


def assert_order_accepted(res: dict, label: str) -> None:
    """The SDK wraps rejections inside response.data.statuses[].error while the outer
    status stays "ok", so checking only res["status"] reports false PASS results."""
    if res.get("status") != "ok":
        raise RuntimeError(f"{label} 失败: {res}")
    statuses = ((res.get("response") or {}).get("data") or {}).get("statuses") or []
    if not statuses:
        raise RuntimeError(f"{label} 未返回任何订单状态: {res}")
    errors = [s.get("error") for s in statuses if isinstance(s, dict) and s.get("error")]
    if errors:
        raise RuntimeError(f"{label} 被拒绝: {errors}")


def run_smoke_order(coin: str, market: dict):
    try:
        from dotenv import load_dotenv
        from eth_account import Account
        from hyperliquid.exchange import Exchange
        from hyperliquid.info import Info
        from hyperliquid.utils import constants
    except ImportError as exc:
        print(
            "[ERROR] 缺少 Python 交易依赖，请先执行:\n"
            "  pip install hyperliquid-python-sdk eth-account python-dotenv requests"
        )
        raise SystemExit(1) from exc

    load_dotenv()
    main_address = os.getenv("HL_MAIN_ADDRESS", "").strip()
    agent_pk = os.getenv("HL_AGENT_PRIVATE_KEY", "").strip()
    if not main_address or not agent_pk:
        print("[ERROR] 请先在本地 .env 配置 HL_MAIN_ADDRESS 与 HL_AGENT_PRIVATE_KEY（切勿提交至 Git）")
        raise SystemExit(1)

    wallet = Account.from_key(agent_pk)
    info = Info(constants.TESTNET_API_URL, skip_ws=True)
    exchange = Exchange(wallet, constants.TESTNET_API_URL, account_address=main_address)

    # 1. 查询 Testnet 账户余额
    user_state = info.user_state(main_address)
    acct_val = float(user_state["marginSummary"]["accountValue"])
    print(f"[1/4] Testnet 账户净值: ${acct_val:.2f} USDC (Agent={wallet.address})")
    if acct_val < 15:
        print("[WARN] Testnet 余额低于 $15，请先领取测试网 USDC 后重试")
        raise SystemExit(1)

    # 2. 挂一笔远离盘口 (-8%) 的最小名义额 (~$15) Post-Only (Alo) 买单，验证签名与精度
    safe_bid = market["sampleSafeOrder"]["limitPx"]
    sz = market["sampleSafeOrder"]["sz"]
    print(f"[2/4] 发送 Testnet ALO 冒烟挂单: BUY {sz} {coin} @ {safe_bid} (远离盘口 8%)")
    order_res = exchange.order(coin, True, sz, safe_bid, {"limit": {"tif": "Alo"}})
    assert_order_accepted(order_res, "ALO 下单")
    statuses = ((order_res.get("response") or {}).get("data") or {}).get("statuses") or []
    resting_oid = next(
        (s["resting"]["oid"] for s in statuses if isinstance(s, dict) and isinstance(s.get("resting"), dict)),
        None,
    )

    # 3. 校验挂单确实落链 + 非阻塞探测 scheduleCancel (Dead-Man Switch)
    time.sleep(1.5)
    open_orders = [o for o in info.open_orders(main_address) if o["coin"] == coin]
    if resting_oid is None or not any(o.get("oid") == resting_oid for o in open_orders):
        raise RuntimeError(
            f"ALO 挂单未出现在链上活动挂单中 (oid={resting_oid}, 当前 {len(open_orders)} 笔)，不能判定验证通过"
        )
    print(f"[3/4] 链上活动挂单核验: 找到 {len(open_orders)} 笔 {coin} 挂单（含 oid={resting_oid}）")
    try:
        dms_res = exchange.schedule_cancel(int(time.time() * 1000) + 30_000)
        print(f"      Dead-Man Switch (scheduleCancel +30s) 返回: {dms_res}")
    except Exception as dms_err:
        print(f"      Dead-Man Switch 提示（新账号累计成交未满 $1M 属正常）: {dms_err}")

    # 4. 清理测试挂单并确认链上已清空
    cancels = [{"coin": coin, "oid": o["oid"]} for o in open_orders]
    if cancels:
        cancel_res = exchange.bulk_cancel(cancels)
        assert_order_accepted(cancel_res, "批量撤单")
        print(f"[4/4] 已自动撤销 {len(cancels)} 笔冒烟测试挂单: {cancel_res.get('status')}")
        time.sleep(1.5)
        remaining = [o for o in info.open_orders(main_address) if o["coin"] == coin]
        if remaining:
            raise RuntimeError(f"撤单后仍有 {len(remaining)} 笔 {coin} 挂单残留，验证未通过")
    else:
        raise RuntimeError("挂单核验后未找到可撤销的挂单，撤单链路未被验证")

    print("\n[PASS] Testnet 签名鉴权、Tick 精度、ALO 挂单落链与批量撤单全链路验证通过！")


def main():
    parser = argparse.ArgumentParser(description="Hyperliquid Testnet 实时行情与签名交易冒烟验证工具")
    parser.add_argument("--coin", default="ETH", help="验证标的（Testnet 推荐 ETH 或 BTC，流动性最佳）")
    parser.add_argument("--dry-run", action="store_true", help="仅只读探测 Testnet 实时行情与点差（无需私钥）")
    parser.add_argument("--verify-all", action="store_true", help="批量探测全部 8 个核心币种在 Testnet 的合约与现货兼容性")
    parser.add_argument("--smoke-order", action="store_true", help="执行真实 Testnet ALO 挂单/撤单与 DMS 冒烟测试")
    args = parser.parse_args()

    if args.verify_all:
        meta, ctxs = post_info({"type": "metaAndAssetCtxs"})
        spot_meta, spot_ctxs = post_info({"type": "spotMetaAndAssetCtxs"})
        results = []
        for c in ["BTC", "ETH", "SOL", "HYPE", "SUI", "ARB", "DOGE", "PURR"]:
            results.append(inspect_testnet_market(c, meta, ctxs, spot_meta, spot_ctxs))
        print(json.dumps({
            "checkedAtUtc": datetime.now(timezone.utc).isoformat(),
            "network": "hyperliquid_testnet",
            "markets": results,
        }, ensure_ascii=False, indent=2))
        return

    coin = args.coin.strip().upper()
    market = inspect_testnet_market(coin)
    report = {
        "checkedAtUtc": datetime.now(timezone.utc).isoformat(),
        "network": "hyperliquid_testnet",
        "market": market,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))

    if args.smoke_order and not args.dry_run:
        run_smoke_order(coin, market)


if __name__ == "__main__":
    main()
