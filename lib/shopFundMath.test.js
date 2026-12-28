import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertExpenseNote,
  assertManagerLargeExpenseNote,
  MANAGER_EXPENSE_WARN_AMOUNT,
  normalizeExpenseNote,
  shopTillBalance,
  summarizeRowsForFundClose,
} from "./shopFundCloseMath.js";

describe("shop till math", () => {
  it("két = nạp + thu TM − chi", () => {
    assert.equal(
      shopTillBalance({ fundIn: 100000, cashSales: 50000, expense: 30000 }),
      120000
    );
  });

  it("summarizeRowsForFundClose tách thu CK khỏi két", () => {
    const s = summarizeRowsForFundClose([
      { type: "fund_in", amount: 200000, businessLine: "shop" },
      {
        type: "income",
        amount: 80000,
        category: "bán hàng",
        paymentMethod: "cash",
        source: "pos",
      },
      {
        type: "income",
        amount: 50000,
        category: "bán hàng",
        paymentMethod: "banking",
        source: "pos",
      },
      { type: "expense", amount: 40000, category: "khác", businessLine: "shop" },
    ]);
    assert.equal(s.fundIn, 200000);
    assert.equal(s.cashSales, 80000);
    assert.equal(s.expense, 40000);
    assert.equal(s.balance, 240000);
  });

  it("assertExpenseNote bắt buộc nội dung rõ (≥ 8 ký tự)", () => {
    assert.throws(() => assertExpenseNote("  mua đá "), /Ghi rõ nội dung chi/);
    assert.equal(normalizeExpenseNote("  mua đá  "), "mua đá");
    assert.equal(assertExpenseNote("mua đá hôm nay"), "mua đá hôm nay");
  });

  it("vốn CĐT chuyển khoản vào quỹ và chi quỹ bằng CK đều tính vào két", () => {
    const s = summarizeRowsForFundClose([
      { type: "fund_in", amount: 100000, paymentMethod: "cash" },
      {
        type: "fund_in",
        amount: 500000,
        paymentMethod: "banking",
        source: "capital_to_shop",
      },
      { type: "expense", amount: 20000, paymentMethod: "cash" },
      { type: "expense", amount: 80000, paymentMethod: "banking" },
      {
        type: "income",
        amount: 30000,
        category: "bán hàng",
        paymentMethod: "cash",
        source: "pos",
      },
      {
        type: "income",
        amount: 70000,
        category: "bán hàng",
        paymentMethod: "banking",
        source: "pos",
      },
    ]);
    assert.equal(s.fundIn, 600000);
    assert.equal(s.expense, 100000);
    assert.equal(s.cashSales, 30000);
    assert.equal(s.balance, 530000);
  });

  it("QL chi lớn bắt buộc ghi chú dài", () => {
    assert.throws(
      () =>
        assertManagerLargeExpenseNote({
          amount: MANAGER_EXPENSE_WARN_AMOUNT,
          note: "mua đồ ngắn",
          investorPlus: false,
        }),
      /20 ký tự/
    );
    assert.equal(
      assertManagerLargeExpenseNote({
        amount: MANAGER_EXPENSE_WARN_AMOUNT,
        note: "Mua đá + nước uống cho quán cả tuần",
        investorPlus: false,
      }).length >= 20,
      true
    );
  });
});
