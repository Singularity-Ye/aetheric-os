import { setIcon, Notice } from "obsidian";
import type { CloudBotSnapshot, CouponItem, SteamSkinData } from "../../services/CloudBotService";

/**
 * PersonalLifeWidgets: 封装仙尊私人化生活与资产监控挂件（Steam 饰品大盘、外卖商家优惠券）
 * 架构意义：将带有强个人偏好的业务与天工台开源通用内核解耦，作为可配置的挂件槽位注入。
 */
export class PersonalLifeWidgets {
  /**
   * 渲染 Steam CS:GO 饰品行情监控面板（持仓市值、浮动盈亏、24h成交量、今日整点走势曲线）
   */
  public static renderSteamMonitorTab(container: HTMLElement, steam: SteamSkinData | null | undefined): void {
    const deck = container.createDiv({ cls: "aos-steam-deck" });

    if (!steam) {
      deck.createDiv({ cls: "aos-empty-state", text: "暂无饰品监控数据，请点击右上角「云端同步」" });
      return;
    }

    const targetRow = deck.createDiv({ cls: "aos-steam-target-row" });
    const targetInfo = targetRow.createDiv({ cls: "aos-steam-target-info" });
    const targetIcon = targetInfo.createSpan({ cls: "target-ico" });
    setIcon(targetIcon, "box");
    targetInfo.createSpan({ cls: "aos-steam-target-name", text: `${steam.item_name} × ${steam.count} 件` });

    const priceGroup = targetRow.createDiv({ cls: "aos-steam-price-group" });
    priceGroup.createSpan({ cls: "aos-steam-price-main", text: `¥${steam.lowest_price_cny.toFixed(2)}` });
    priceGroup.createSpan({ cls: "aos-steam-price-sub", text: `(${steam.lowest_price_uah.toFixed(0)} UAH)` });

    const metricsRow = deck.createDiv({ cls: "aos-steam-metrics-row" });

    const totalVal = (steam.count * steam.lowest_price_cny).toFixed(2);
    const m1 = metricsRow.createDiv({ cls: "aos-mini-metric" });
    m1.createSpan({ cls: "metric-label", text: "持仓总市值" });
    m1.createSpan({ cls: "metric-val", text: `¥${totalVal}` });
    m1.createSpan({ cls: "metric-sub", text: `建仓单价 ¥${steam.buy_unit.toFixed(2)}` });

    const totalCost = steam.count * steam.buy_unit;
    const profit = (steam.count * steam.lowest_price_cny) - totalCost;
    const profitPercent = ((profit / totalCost) * 100).toFixed(1);
    const isPos = profit >= 0;
    const m2 = metricsRow.createDiv({ cls: "aos-mini-metric" });
    m2.createSpan({ cls: "metric-label", text: "持仓浮动盈亏" });
    m2.createSpan({ cls: "metric-val", text: `${isPos ? "+" : ""}¥${profit.toFixed(2)}` });
    m2.createSpan({ cls: `metric-sub ${isPos ? "is-pos" : "is-neg"}`, text: `${isPos ? "▲" : "▼"} ${isPos ? "+" : ""}${profitPercent}%` });

    const m3 = metricsRow.createDiv({ cls: "aos-mini-metric" });
    m3.createSpan({ cls: "metric-label", text: "24h 市场成交量" });
    m3.createSpan({ cls: "metric-val", text: `${steam.volume} 件` });
    m3.createSpan({ cls: "metric-sub", text: `汇率 1¥ ≈ ${steam.rate_uah_per_cny.toFixed(2)} UAH` });

    const chartWrap = deck.createDiv({ cls: "aos-steam-chart-wrap" });
    const chartHeader = chartWrap.createDiv({ cls: "aos-chart-header" });
    chartHeader.createSpan({ text: "今日整点价格曲线 (CNY)" });
    const updatedTime = steam.checked_at.slice(11, 16);
    chartHeader.createSpan({ text: `最新巡检 ${updatedTime}` });

    const history = steam.history || [];
    if (history.length >= 2) {
      const prices = history.map(h => h.price);
      const minP = Math.min(...prices) * 0.98;
      const maxP = Math.max(...prices) * 1.02;
      const range = maxP - minP || 1;

      const width = 360;
      const height = 48;
      const pts = history.map((h, i) => {
        const x = (i / (history.length - 1)) * (width - 16) + 8;
        const y = height - 6 - ((h.price - minP) / range) * (height - 12);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(" ");

      const firstX = pts.split(" ")[0].split(",")[0];
      const lastX = pts.split(" ")[pts.split(" ").length - 1].split(",")[0];
      const svgHtml = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" class="aos-steam-sparkline">
        <defs>
          <linearGradient id="steamGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#a96f17" stop-opacity="0.35" />
            <stop offset="100%" stop-color="#a96f17" stop-opacity="0.0" />
          </linearGradient>
        </defs>
        <path d="M ${pts} L ${lastX},${height} L ${firstX},${height} Z" fill="url(#steamGrad)" />
        <polyline points="${pts}" fill="none" stroke="#a96f17" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>`;
      const host = chartWrap.createDiv();
      host.innerHTML = svgHtml;
    }
  }

  /**
   * 渲染美团外卖商家优惠券专区（立减优惠、领券跳转）
   */
  public static renderCouponTab(container: HTMLElement, snapshot: CloudBotSnapshot | null | undefined): void {
    const coupons = snapshot?.coupons || [];
    const deck = container.createDiv({ cls: "aos-coupon-deck" });

    const header = deck.createDiv({ cls: "aos-coupon-header" });
    header.createSpan({ text: `今日美团外卖商家券 · 共 ${coupons.length} 张` });
    const updateTime = snapshot?.updated_at ? snapshot.updated_at.slice(11, 16) : "今日已更新";
    header.createSpan({ cls: "aos-coupon-time", text: `更新于 ${updateTime}` });

    if (coupons.length === 0) {
      deck.createDiv({ cls: "aos-empty-state", text: "今日暂无可用商家券，请点击右上角「云端同步」刷新" });
      return;
    }

    const list = deck.createDiv({ cls: "aos-coupon-list" });
    for (const c of coupons) {
      const row = list.createDiv({ cls: "aos-coupon-row" });
      const info = row.createDiv({ cls: "aos-coupon-info" });
      info.createSpan({ cls: "discount-pill", text: `立减 ¥${c.discount_yuan}` });
      info.createSpan({ cls: "shop-name", text: c.shop_name, attr: { title: c.shop_name } });

      if (c.coupon_url) {
        const getBtn = row.createEl("button", {
          cls: "aos-coupon-get-btn",
          text: "一键领券 ↗"
        });
        getBtn.addEventListener("click", () => {
          window.open(c.coupon_url, "_blank");
        });
      }
    }
  }
}
