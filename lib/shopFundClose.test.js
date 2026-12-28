import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addFundTotals,
  applyTillBaseline,
  normalizeTillBaseline,
  tillBaselineOffset,
  canCloseMonthKey,
  combineLifetimeWithMonth,
  emptyFundTotals,
  isTrustedShopFundClose,
  nextMonthKey,
  normalizeFundTotals,
  monthKeyFromFundRow,
  previousMonthKey,
  SHOP_FUND_SCAN_VERSION,
  summarizeRowsForFundClose,
} from "./shopFundCloseMath.js";

describe("shopFundClose pure", () => {
  it("previousMonthKey from mid November → 2026-10", () => {
    assert.equal(previousMonthKey(new Date(2026, 10, 17)), "2026-10");
  });

  it("nextMonthKey rolls year", () => {
    assert.equal(nextMonthKey("2026-12"), "2027-01");
  });

  it("addFundTotals stacks balance", () => {
    const a = {
      fundIn: 100,
      capitalIn: 80,
      cashSales: 50,
      expense: 20,
      inventory: 15,
      balance: 130,
    };
    const b = { fundIn: 10, cashSales: 5, expense: 3, balance: 12 };
    assert.deepEqual(addFundTotals(a, b), {
      opening: 0,
      fundIn: 110,
      capitalIn: 80,
      cashSales: 55,
      expense: 23,
      inventory: 15,
      balance: 142,
    });
  });

  it("combineLifetimeWithMonth = chốt + tháng này", () => {
    const close = { fundIn: 1000, cashSales: 500, expense: 200, balance: 1300 };
    const month = { fundIn: 100, cashSales: 80, expense: 50, balance: 130 };
    assert.equal(combineLifetimeWithMonth(close, month).balance, 1430);
  });

  it("empty + month keeps month", () => {
    const month = {
      opening: 0,
      fundIn: 10,
      capitalIn: 10,
      cashSales: 0,
      expense: 2,
      inventory: 2,
      balance: 8,
    };
    assert.deepEqual(combineLifetimeWithMonth(emptyFundTotals(), month), month);
  });

  it("canCloseMonthKey blocks current month", () => {
    const now = new Date(2026, 10, 17);
    assert.equal(canCloseMonthKey("2026-10", now), true);
    assert.equal(canCloseMonthKey("2026-11", now), false);
  });

  it("summarizeRowsForFundClose uses cash sales + fund", () => {
    const rows = [
      { type: "fund_in", amount: 100000, businessLine: "shop" },
      {
        type: "expense",
        amount: 20000,
        category: "nhập hàng",
        businessLine: "shop",
      },
      {
        type: "income",
        category: "bán hàng",
        source: "pos",
        paymentMethod: "cash",
        amount: 50000,
      },
      {
        type: "income",
        category: "bán hàng",
        source: "pos",
        paymentMethod: "banking",
        amount: 30000,
      },
    ];
    const s = summarizeRowsForFundClose(rows);
    assert.equal(s.fundIn, 100000);
    assert.equal(s.cashSales, 50000);
    assert.equal(s.expense, 20000);
    assert.equal(s.balance, 130000);
  });

  it("only sealed + scanVersion closes are trusted", () => {
    assert.equal(
      isTrustedShopFundClose({
        monthKey: "2026-10",
        sealed: true,
        scanVersion: SHOP_FUND_SCAN_VERSION,
        balance: 1,
      }),
      true
    );
    assert.equal(
      isTrustedShopFundClose({
        monthKey: "2026-10",
        sealed: true,
        scanVersion: 2,
        balance: 1,
      }),
      false
    );
    assert.equal(
      isTrustedShopFundClose({ monthKey: "2026-10", sealed: false }),
      false
    );
    assert.equal(isTrustedShopFundClose({ sealed: true }), false);
  });

  it("normalizeFundTotals recomputes balance", () => {
    assert.deepEqual(
      normalizeFundTotals({ fundIn: 100, cashSales: 40, expense: 25, balance: 999 }),
      {
        opening: 0,
        fundIn: 100,
        capitalIn: 0,
        cashSales: 40,
        expense: 25,
        inventory: 0,
        balance: 115,
      }
    );
  });

  it("mốc két 14/12 = 0đ: bỏ số dư cũ, chỉ cộng phiếu từ mốc", () => {
    // Sổ từ đầu đến hết 13/12: két sổ còn 2.000.000 (thực tế đã thanh lý về 0)
    const before = { fundIn: 5000000, cashSales: 1000000, expense: 4000000 };
    // Lũy kế đến hôm nay = trước mốc + từ 14/12
    const sinceMark = {
      fundIn: 300000,
      capitalIn: 300000,
      cashSales: 450000,
      expense: 200000,
      inventory: 150000,
    };
    const lifetime = addFundTotals(before, sinceMark);
    assert.equal(lifetime.balance, 2000000 + 550000);

    const offset = tillBaselineOffset(before, { date: "2026-12-14", amount: 0 });
    const till = applyTillBaseline(lifetime, offset);
    assert.equal(till.balance, 550000);
    assert.equal(till.capitalIn, 300000);
    assert.equal(till.inventory, 150000);
    assert.equal(till.opening, 0);
  });

  it("mốc két có tiền đầu: két = số đếm ở mốc + phiếu từ mốc", () => {
    const before = { fundIn: 900, cashSales: 100, expense: 700 };
    const offset = tillBaselineOffset(before, { date: "2026-12-14", amount: 50 });
    const till = applyTillBaseline(
      addFundTotals(before, { cashSales: 30, expense: 10 }),
      offset
    );
    assert.equal(till.opening, 50);
    assert.equal(till.balance, 70);
  });

  it("không có mốc thì giữ nguyên lũy kế", () => {
    const lifetime = normalizeFundTotals({ fundIn: 100, cashSales: 20, expense: 30 });
    assert.equal(applyTillBaseline(lifetime, tillBaselineOffset({}, null)).balance, 90);
  });

  it("normalizeTillBaseline chỉ nhận ngày YYYY-MM-DD", () => {
    assert.deepEqual(normalizeTillBaseline({ date: "2026-12-14", amount: "0" }), {
      date: "2026-12-14",
      amount: 0,
    });
    assert.equal(normalizeTillBaseline({ date: "14/12/2026" }), null);
    assert.equal(normalizeTillBaseline(null), null);
  });

  it("tách vốn CĐT chuyển vào và nhập hàng / chi tiêu ra khỏi két", () => {
    const s = summarizeRowsForFundClose([
      {
        type: "fund_in",
        amount: 500000,
        paymentMethod: "banking",
        source: "capital_to_shop",
        capitalEntryId: "c1",
      },
      { type: "fund_in", amount: 50000, paymentMethod: "cash", source: "shop_fund" },
      {
        type: "expense",
        amount: 200000,
        source: "inventory_receive",
        category: "nhập hàng",
      },
      { type: "expense", amount: 30000, category: "điện nước" },
      { type: "expense", amount: 70000, paymentMethod: "banking", category: "trả lương" },
      {
        type: "income",
        category: "bán hàng",
        source: "pos",
        paymentMethod: "cash",
        amount: 120000,
      },
    ]);
    assert.equal(s.fundIn, 550000);
    assert.equal(s.capitalIn, 500000);
    assert.equal(s.expense, 300000);
    assert.equal(s.inventory, 200000);
    assert.equal(s.balance, 120000 + 550000 - 300000);
  });

  it("lifetime = sealed prior + current month without recounting prior", () => {
    const sealed = { fundIn: 900, cashSales: 400, expense: 100, balance: 1200 };
    const month = { fundIn: 50, cashSales: 30, expense: 10, balance: 70 };
    assert.equal(combineLifetimeWithMonth(sealed, month).balance, 1270);
  });

  it("monthKeyFromFundRow reads businessDate dd/MM/yyyy", () => {
    assert.equal(
      monthKeyFromFundRow({ businessDate: "18/11/2026" }),
      "2026-11"
    );
  });

  it("monthKeyFromFundRow falls back to dateKey", () => {
    assert.equal(monthKeyFromFundRow({ dateKey: "2026-10-03" }), "2026-10");
  });
});
