/**
 * Báo cáo lãi theo kỳ — gom bán hàng, quỹ cửa hàng, vốn, hao hụt.
 * Không Firebase.
 *
 * Hai cách tính, không trộn (trộn = trừ tiền hàng 2 lần):
 * - Theo tiền đã chi (cashProfit): doanh thu − nhập hàng từ quỹ − chi vận hành.
 *   Hao hụt không trừ thêm — tiền mua hàng hỏng đã nằm trong tiền nhập.
 * - Theo hàng đã bán (netProfit): doanh thu − giá vốn lúc bán − hao hụt − chi vận hành.
 * Chuyển vốn → quỹ là chuyển nội bộ, không phải chi phí.
 */
import { summarizeLiveGoodsPnl } from "./cogs.js";
import { normalizeExpenseCategory } from "./expenseCategories.js";
import { stocktakeLossValue, summarizeStockOuts } from "./stockOut.js";

// Mirror expenses.js / receipts.js — hai file đó import Firebase, không test thuần được.
const CAPITAL_FUND_IN_SOURCES = new Set([
  "capital_to_shop",
  "transfer_capital_to_shop",
]);

function amountOf(row) {
  return Math.round(Number(row?.amount) || 0);
}

function isGoodsIncome(tx) {
  if (!tx || tx.type !== "income") return false;
  if (tx.businessLine === "construction") return false;
  const cat = String(tx.category || "")
    .trim()
    .toLowerCase();
  if (cat === "bán hàng" || cat === "ban hang" || cat === "pos") return true;
  if (cat === "dịch vụ xây dựng" || cat === "dich vu xay dung") return false;
  const source = String(tx.source || "").toLowerCase();
  if (source === "construction_service") return false;
  return source === "pos" || source === "banking_by_date";
}

function isFundIn(row) {
  return row?.type === "fund_in";
}

function isShopExpense(row) {
  return row?.type === "expense";
}

function isShopFundEntry(row) {
  if (!row || row.businessLine === "construction") return false;
  return isFundIn(row) || isShopExpense(row);
}

function isShopOperatingExpense(row) {
  if (!isShopExpense(row) || row.businessLine === "construction") return false;
  return !String(row.source || "")
    .toLowerCase()
    .startsWith("transfer_");
}

function isInventoryFundExpense(row) {
  if (!isShopExpense(row) || row.businessLine === "construction") return false;
  const source = String(row.source || "");
  if (source === "inventory_receive" || source === "inventory_backfill") {
    return true;
  }
  return normalizeExpenseCategory(row.category) === "nhập hàng";
}

export function isFundInFromCapital(row) {
  if (!isFundIn(row)) return false;
  if (row.capitalEntryId) return true;
  return CAPITAL_FUND_IN_SOURCES.has(String(row.source || ""));
}

/** Loại dòng chi vốn: chuyển quỹ quán / chuyển XD / nhập hàng / chi khác. */
export function capitalExpenseKind(entry) {
  if (!entry || entry.kind !== "expense") return null;
  if (entry.toShopFund || entry.shopFundTxId) return "to_shop";
  if (entry.toConstructionFund || entry.constructionFundTxId) {
    return "to_construction";
  }
  if (String(entry.source || "") === "inventory_receive") return "inventory";
  return "other";
}

export function buildPeriodReport({
  transactions = [],
  capitalEntries = [],
  stockOuts = [],
  stocktakes = [],
  productsById = {},
} = {}) {
  const sales = [];
  let cashSales = 0;
  let bankingSales = 0;

  const fund = {
    fundInFromCapital: 0,
    fundInOther: 0,
    fundInBanking: 0,
    inventoryCash: 0,
    inventoryBanking: 0,
    opexCash: 0,
    opexBanking: 0,
    transferOutCash: 0,
  };
  const opexByCategory = {};

  for (const t of transactions || []) {
    if (isGoodsIncome(t)) {
      sales.push(t);
      if (t.paymentMethod === "banking") bankingSales += amountOf(t);
      else cashSales += amountOf(t);
      continue;
    }
    if (!isShopFundEntry(t)) continue;
    const amount = amountOf(t);
    const banking = t.paymentMethod === "banking";

    if (isFundIn(t)) {
      if (banking) fund.fundInBanking += amount;
      else if (isFundInFromCapital(t)) fund.fundInFromCapital += amount;
      else fund.fundInOther += amount;
      continue;
    }
    if (!isShopExpense(t)) continue;

    if (!isShopOperatingExpense(t)) {
      if (!banking) fund.transferOutCash += amount;
      continue;
    }
    if (isInventoryFundExpense(t)) {
      if (banking) fund.inventoryBanking += amount;
      else fund.inventoryCash += amount;
      continue;
    }
    if (banking) fund.opexBanking += amount;
    else fund.opexCash += amount;
    const cat = normalizeExpenseCategory(t.category);
    opexByCategory[cat] = (opexByCategory[cat] || 0) + amount;
  }

  const live = summarizeLiveGoodsPnl(sales, productsById);
  const revenue = cashSales + bankingSales;
  const cogs = live.cogs;
  const grossMargin = revenue - cogs;

  const stockOut = summarizeStockOuts(stockOuts);
  const stocktakeLoss = Math.round(stocktakeLossValue(stocktakes));
  const lossTotal = Math.round(stockOut.total) + stocktakeLoss;

  const opex = fund.opexCash + fund.opexBanking;
  const netProfit = grossMargin - lossTotal - opex;
  const fundInventory = fund.inventoryCash + fund.inventoryBanking;
  const cashProfit = revenue - fundInventory - opex;

  const capital = {
    toShop: 0,
    toConstruction: 0,
    inventory: 0,
    other: 0,
    contributed: 0,
  };
  for (const entry of capitalEntries || []) {
    if (!entry) continue;
    if (entry.kind === "initial" || entry.kind === "contribution") {
      capital.contributed += amountOf(entry);
      continue;
    }
    const kind = capitalExpenseKind(entry);
    if (kind === "to_shop") capital.toShop += amountOf(entry);
    else if (kind === "to_construction") capital.toConstruction += amountOf(entry);
    else if (kind === "inventory") capital.inventory += amountOf(entry);
    else if (kind === "other") capital.other += amountOf(entry);
  }

  const tillChange =
    fund.fundInFromCapital +
    fund.fundInOther +
    cashSales -
    fund.inventoryCash -
    fund.opexCash -
    fund.transferOutCash;

  const shopSpend =
    fund.inventoryCash + fund.inventoryBanking + fund.opexCash + fund.opexBanking;
  const capitalSpend = capital.inventory + capital.other;

  return {
    sales: {
      revenue,
      cash: cashSales,
      banking: bankingSales,
      count: sales.length,
    },
    profit: {
      revenue,
      cogs,
      grossMargin,
      stockOutLoss: Math.round(stockOut.total),
      stockOutPaid: Math.round(stockOut.paidTotal),
      stockOutByReason: stockOut.lossByReason,
      stocktakeLoss,
      lossTotal,
      opex,
      opexByCategory,
      netProfit,
      fundInventory,
      cashProfit,
      cashProfitWithCapital: cashProfit - capital.inventory,
      cogsEstimated: live.estimated,
    },
    fund: {
      ...fund,
      cashSales,
      tillChange,
    },
    capital,
    spend: {
      shop: shopSpend,
      capital: capitalSpend,
      total: shopSpend + capitalSpend,
      inventory:
        fund.inventoryCash + fund.inventoryBanking + capital.inventory,
    },
  };
}
