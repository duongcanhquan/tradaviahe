import { summarizeLiveGoodsPnl } from "./cogs.js";
import { isShopOperatingExpense, isInventoryFundExpense } from "./expenses";
import { isGoodsIncome } from "./receipts";

/** Opex for Lens 2 — exclude inventory purchases */
export function isAccrualShopOpex(row) {
  if (!isShopOperatingExpense(row)) return false;
  if (isInventoryFundExpense(row)) return false;
  return true;
}

/**
 * @param {Array} transactions
 * @param {Record<string, object>} [productsById] — chỉ dùng cho bill cũ thiếu giá lúc bán
 */
export function summarizeShopPnl(transactions = [], productsById = {}) {
  let cashOpex = 0;
  let accrualOpex = 0;
  let inventoryPurchase = 0;

  const sales = [];
  for (const t of transactions) {
    if (isGoodsIncome(t)) sales.push(t);
    if (isShopOperatingExpense(t)) {
      const amt = Number(t.amount) || 0;
      cashOpex += amt;
      if (isInventoryFundExpense(t)) inventoryPurchase += amt;
      else accrualOpex += amt;
    }
  }

  const live = summarizeLiveGoodsPnl(sales, productsById);
  const cashProfit = live.cashRevenue - cashOpex;
  const operatingProfit = live.grossMargin - accrualOpex;

  return {
    revenue: live.revenue,
    cashRevenue: live.cashRevenue,
    cogs: live.cogs,
    cashOpex,
    accrualOpex,
    inventoryPurchase,
    cashProfit,
    grossMargin: live.grossMargin,
    operatingProfit,
    cogsEstimated: live.estimated,
    cogsUnknownRevenue: live.unknownRevenue,
  };
}
