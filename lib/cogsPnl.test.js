import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertSellPriceCoversCost,
  resolveTxLivePnl,
  summarizeLiveGoodsPnl,
} from "./cogs.js";

describe("lãi theo giá hiện tại trên sổ", () => {
  const catalogNow = {
    tra: {
      id: "tra",
      name: "Trà đá",
      kind: "finished",
      costMode: "manual",
      price: 12000,
      cost: 4000,
    },
  };

  it("đổi giá bán + cost → mọi bill dùng cùng giá mới, không lẫn giá cũ", () => {
    const sales = [
      {
        type: "income",
        category: "bán hàng",
        source: "pos",
        amount: 10000,
        items: [
          {
            productId: "tra",
            qty: 1,
            unitPrice: 10000,
            unitCost: 3000,
            lineRevenue: 10000,
            lineCogs: 3000,
          },
        ],
      },
      {
        type: "income",
        category: "bán hàng",
        source: "pos",
        amount: 11000,
        items: [
          {
            productId: "tra",
            qty: 1,
            unitPrice: 11000,
            unitCost: 3500,
            lineRevenue: 11000,
            lineCogs: 3500,
          },
        ],
      },
    ];

    const pnl = summarizeLiveGoodsPnl(sales, catalogNow);
    // 2 ly × giá bán mới 12.000 − 2 × cost mới 4.000
    assert.equal(pnl.revenue, 24000);
    assert.equal(pnl.cogs, 8000);
    assert.equal(pnl.grossMargin, 16000);
    assert.equal(pnl.cashRevenue, 21000);
  });

  it("resolveTxLivePnl bỏ snapshot giá cũ khi món còn trên sổ", () => {
    const r = resolveTxLivePnl(
      {
        amount: 10000,
        items: [
          {
            productId: "tra",
            qty: 2,
            unitPrice: 10000,
            unitCost: 3000,
            lineCogs: 6000,
          },
        ],
      },
      catalogNow
    );
    assert.equal(r.revenue, 24000);
    assert.equal(r.cogs, 8000);
    assert.equal(r.source, "live");
  });

  it("món đã xóa → giữ giá trên phiếu", () => {
    const r = resolveTxLivePnl(
      {
        amount: 9000,
        cogsTotal: 2000,
        cogsStatus: "snapshotted",
        items: [
          {
            productId: "gone",
            qty: 1,
            unitPrice: 9000,
            unitCost: 2000,
            lineRevenue: 9000,
            lineCogs: 2000,
          },
        ],
      },
      catalogNow
    );
    assert.equal(r.revenue, 9000);
    assert.equal(r.cogs, 2000);
    assert.equal(r.source, "estimated");
  });

  it("cấm giá bán thấp hơn giá vốn", () => {
    assert.throws(
      () =>
        assertSellPriceCoversCost({
          id: "tra",
          name: "Trà đá",
          kind: "finished",
          costMode: "manual",
          price: 3000,
          cost: 4000,
        }),
      /giá bán|giá vốn/i
    );
  });

  it("cho phép giá bán bằng hoặc cao hơn giá vốn", () => {
    assert.doesNotThrow(() =>
      assertSellPriceCoversCost({
        id: "tra",
        name: "Trà đá",
        kind: "finished",
        costMode: "manual",
        price: 4000,
        cost: 4000,
      })
    );
    assert.doesNotThrow(() =>
      assertSellPriceCoversCost({
        id: "tra",
        name: "Trà đá",
        kind: "finished",
        costMode: "manual",
        price: 12000,
        cost: 4000,
      })
    );
  });

  it("cost = 0 chưa ghi vốn thì không chặn", () => {
    assert.doesNotThrow(() =>
      assertSellPriceCoversCost({
        id: "tra",
        name: "Trà đá",
        kind: "finished",
        costMode: "manual",
        price: 10000,
        cost: 0,
      })
    );
  });
});
