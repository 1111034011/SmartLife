'use strict';
/*
 * 股票資產計算（只做紀錄與資訊呈現，不下單、不預測）
 * ------------------------------------------------------------
 * 成本法：移動平均成本。依「交易日期 → 建立順序」重播所有交易。
 *   買進：投入成本 += 股數 × 成交價 + 手續費
 *   賣出：先以目前平均成本移除對應成本；已實現損益 = 股數 × 成交價 − 手續費(含稅) − 移除成本
 *   股息：已領股息 += 股息總額 − 手續費(補充保費等)
 *   持有股數不得為負：賣出超過持股的交易序列會被拒絕。
 * 市值 = 持有股數 × 目前價格（不扣預估賣出費用）。未實現損益 = 市值 − 投入成本。
 * 取不到價格的標的不納入市值與損益合計，並以 unpricedCount 標示。
 */
const { round2, round1 } = require('../util');

function sortTrades(trades) {
  return trades.slice().sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return 0;
  });
}

function replay(trades) {
  const positions = {};
  let error = null;
  sortTrades(trades).forEach(function (t) {
    if (error) return;
    let p = positions[t.symbol];
    if (!p) p = positions[t.symbol] = { symbol: t.symbol, name: t.name, sector: t.sector, shares: 0, cost: 0, realized: 0, dividends: 0, fees: 0 };
    p.name = t.name || p.name;
    p.sector = t.sector || p.sector;
    if (t.type === 'buy') {
      p.cost += t.shares * t.price + (t.fee || 0);
      p.shares += t.shares;
      p.fees += t.fee || 0;
    } else if (t.type === 'sell') {
      if (t.shares > p.shares) {
        error = { trade: t, message: t.date + ' 賣出 ' + t.symbol + ' ' + t.shares + ' 股，但當時只持有 ' + p.shares + ' 股' };
        return;
      }
      const avg = p.shares > 0 ? p.cost / p.shares : 0;
      const removed = avg * t.shares;
      p.realized += t.shares * t.price - (t.fee || 0) - removed;
      p.cost -= removed;
      p.shares -= t.shares;
      p.fees += t.fee || 0;
      if (p.shares === 0) p.cost = 0;
    } else if (t.type === 'dividend') {
      p.dividends += (t.amount || 0) - (t.fee || 0);
    }
  });
  return { positions: positions, error: error };
}

// quotes: { [symbol]: { price, source, sourceLabel, updatedAt, isDemo, manual } | undefined }
function portfolio(trades, quotes) {
  const r = replay(trades);
  const holdings = [];
  const closed = [];
  let costBasis = 0, marketValue = 0, pricedCost = 0, unpriced = 0, realized = 0, dividends = 0;
  Object.keys(r.positions).forEach(function (sym) {
    const p = r.positions[sym];
    realized += p.realized;
    dividends += p.dividends;
    if (p.shares <= 0) {
      closed.push({ symbol: p.symbol, name: p.name, realized: round2(p.realized), dividends: round2(p.dividends) });
      return;
    }
    const q = quotes && quotes[sym] ? quotes[sym] : null;
    const cost = round2(p.cost);
    costBasis += cost;
    const h = {
      symbol: p.symbol, name: p.name, sector: p.sector, shares: p.shares, cost: cost,
      avgCost: round2(p.cost / p.shares), realized: round2(p.realized), dividends: round2(p.dividends),
      quote: q, price: q ? q.price : null, marketValue: null, unrealizedPnl: null, pnlPct: null
    };
    if (q) {
      h.marketValue = round2(p.shares * q.price);
      h.unrealizedPnl = round2(h.marketValue - cost);
      h.pnlPct = cost > 0 ? round1(h.unrealizedPnl / cost * 100) : null;
      marketValue += h.marketValue;
      pricedCost += cost;
    } else {
      unpriced++;
    }
    holdings.push(h);
  });
  holdings.sort(function (a, b) { return (b.marketValue || b.cost) - (a.marketValue || a.cost); });
  const unrealized = round2(marketValue - pricedCost);
  return {
    holdings: holdings, closed: closed,
    totals: {
      costBasis: round2(costBasis), marketValue: round2(marketValue), pricedCost: round2(pricedCost),
      unrealizedPnl: unrealized, pnlPct: pricedCost > 0 ? round1(unrealized / pricedCost * 100) : null,
      realizedPnl: round2(realized), dividends: round2(dividends), unpricedCount: unpriced, holdingCount: holdings.length
    }
  };
}

module.exports = { replay: replay, portfolio: portfolio, sortTrades: sortTrades };
