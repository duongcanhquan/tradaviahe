import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildPeriodReport, capitalExpenseKind } from "./periodReport.js";
import { summarizeRowsForFundClose } from "./shopFundCloseMath.js";

const sale = (amount, paymentMethod, cogs) => ({
  type: "income",
  category: "bán hàng",
  source: "pos",
  amount,
  paymentMethod,
  items: [
    {
      productId: "p",
      name: "Món",
      qty: 1,
      unitPrice: amount,
      lineRevenue: amount,
      unitCost: cogs,
      lineCogs: cogs,
    },
  ],
});

describe("buildPeriodReport", () => {
  const transactions = [
    sale(100000, "cash", 40000),
    sale(50000, "banking", 20000),
    {
      type: "fund_in",
      amount: 300000,
      paymentMethod: "cash",
      source: "capital_to_shop",
      capitalEntryId: "cap-1",
    },
    {
      type: "expense",
      amount: 120000,
      paymentMethod: "cash",
      source: "inventory_receive",
      category: "nhập hàng",
    },
    {
      type: "expense",
      amount: 30000,
      paymentMethod: "cash",
      category: "trả lương",
    },
    {
      type: "expense",
      amount: 10000,
      paymentMethod: "banking",
      category: "khác",
    },
    {
      type: "expense",
      amount: 25000,
      paymentMethod: "cash",
      category: "quan hệ",
    },
    {
      type: "expense",
      amount: 60000,
      paymentMethod: "banking",
      category: "thuê nhà",
    },
    {
      type: "expense",
      amount: 15000,
      paymentMethod: "cash",
      category: "tiền điện",
    },
  ];
  const capitalEntries = [
    { kind: "expense", amount: 300000, toShopFund: true, shopFundTxId: "f1" },
    { kind: "expense", amount: 200000, source: "inventory_receive" },
    { kind: "expense", amount: 80000 },
    { kind: "contribution", amount: 1000000 },
  ];
  const stockOuts = [
    { totalCost: 15000, paidAmount: 0, reason: "spoilage" },
    { totalCost: 8000, paidAmount: 8000, reason: "staff_meal" },
  ];
  const stocktakes = [{ shortageValue: 5000, surplusValue: 0 }];

  const r = buildPeriodReport({
    transactions,
    capitalEntries,
    stockOuts,
    stocktakes,
  });

  it("tổng bán tách tiền mặt / chuyển khoản", () => {
    assert.deepEqual(r.sales, {
      revenue: 150000,
      cash: 100000,
      banking: 50000,
      count: 2,
    });
  });

  it("lãi thực trừ quan hệ, thuê nhà, điện nước; không trừ nhập hàng lần hai", () => {
    assert.equal(r.profit.cogs, 60000);
    assert.equal(r.profit.grossMargin, 90000);
    assert.equal(r.profit.lossTotal, 20000);
    assert.equal(r.profit.opex, 140000);
    assert.equal(r.profit.netProfit, 90000 - 20000 - 140000);
    assert.deepEqual(r.profit.opexByCategory, {
      "trả lương": 30000,
      khác: 10000,
      "quan hệ": 25000,
      "thuê nhà": 60000,
      "điện nước": 15000,
    });
  });

  it("lãi theo tiền đã chi trừ nhập hàng từ quỹ, không trừ giá vốn / hao hụt", () => {
    assert.equal(r.profit.fundInventory, 120000);
    assert.equal(r.profit.cashProfit, 150000 - 120000 - 140000);
    assert.equal(r.profit.cashProfitWithCapital, 150000 - 120000 - 140000 - 200000);
  });

  it("két = thu bán TM + vốn chuyển vào quỹ − nhập hàng − chi tiêu từ quỹ", () => {
    assert.equal(r.fund.cashSales, 100000);
    assert.equal(r.fund.bankingSales, 50000);
    assert.equal(r.fund.capitalIn, 300000);
    assert.equal(r.fund.inventory, 120000);
    assert.equal(r.fund.opex, 140000);
    assert.equal(r.fund.opexBanking, 70000);
    assert.equal(r.fund.tillChange, 100000 + 300000 - 120000 - 140000);
  });

  it("vốn chủ đầu tư chuyển khoản vào quỹ vẫn cộng vào két", () => {
    const rep = buildPeriodReport({
      transactions: [
        sale(80000, "cash", 30000),
        sale(60000, "banking", 20000),
        {
          type: "fund_in",
          amount: 500000,
          paymentMethod: "banking",
          source: "capital_to_shop",
          capitalEntryId: "cap-2",
        },
        {
          type: "expense",
          amount: 200000,
          paymentMethod: "cash",
          source: "inventory_receive",
          category: "nhập hàng",
        },
        { type: "expense", amount: 50000, paymentMethod: "cash", category: "khác" },
        {
          type: "expense",
          amount: 40000,
          paymentMethod: "cash",
          source: "transfer_shop_to_construction",
          category: "khác",
        },
      ],
    });
    assert.equal(rep.fund.capitalIn, 500000);
    assert.equal(rep.fund.capitalInBanking, 500000);
    assert.equal(rep.fund.transferOut, 40000);
    assert.equal(rep.fund.tillOut, 200000 + 50000 + 40000);
    assert.equal(rep.fund.tillChange, 80000 + 500000 - 200000 - 50000 - 40000);
  });

  it("két trên báo cáo khớp két Quỹ quán / chốt quỹ", () => {
    assert.equal(
      r.fund.tillChange,
      summarizeRowsForFundClose(transactions).balance
    );
  });

  it("chuyển vốn → quỹ không tính là chi", () => {
    assert.equal(r.capital.toShop, 300000);
    assert.equal(r.capital.inventory, 200000);
    assert.equal(r.capital.other, 80000);
    assert.equal(r.spend.capital, 280000);
    assert.equal(r.spend.shop, 260000);
    assert.equal(r.spend.total, 540000);
    assert.equal(r.spend.inventory, 320000);
  });
});

describe("capitalExpenseKind", () => {
  it("phân loại dòng chi vốn", () => {
    assert.equal(capitalExpenseKind({ kind: "expense", toShopFund: true }), "to_shop");
    assert.equal(
      capitalExpenseKind({ kind: "expense", constructionFundTxId: "x" }),
      "to_construction"
    );
    assert.equal(
      capitalExpenseKind({ kind: "expense", source: "inventory_receive" }),
      "inventory"
    );
    assert.equal(capitalExpenseKind({ kind: "expense" }), "other");
    assert.equal(capitalExpenseKind({ kind: "contribution" }), null);
  });
});
