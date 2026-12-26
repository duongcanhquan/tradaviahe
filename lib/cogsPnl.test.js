import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertSellPriceCoversCost,
  resolveTxLivePnl,
  summarizeLiveGoodsPnl,
} from "./cogs.js";

describe("lãi theo giá lúc bán trên phiếu", () => {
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

  it("đổi giá bán + cost sau đó → bill cũ giữ giá lúc bán", () => {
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
    assert.equal(pnl.revenue, 21000);
    assert.equal(pnl.cogs, 6500);
    assert.equal(pnl.grossMargin, 14500);
    assert.equal(pnl.cashRevenue, 21000);
    assert.equal(pnl.estimated, false);
  });

  it("nhập đợt sau giá vốn cao hơn không tính lại bill đã bán", () => {
    const catalogAfterReceive = {
      a: {
        id: "a",
        name: "A",
        kind: "finished",
        costMode: "manual",
        price: 160000,
        cost: 120000,
      },
    };
    const pnl = summarizeLiveGoodsPnl(
      [
        {
          type: "income",
          category: "bán hàng",
          source: "pos",
          amount: 150000,
          items: [
            {
              productId: "a",
              qty: 1,
              unitPrice: 150000,
              unitCost: 100000,
              lineRevenue: 150000,
              lineCogs: 100000,
            },
          ],
        },
      ],
      catalogAfterReceive
    );
    assert.equal(pnl.revenue, 150000);
    assert.equal(pnl.cogs, 100000);
    assert.equal(pnl.grossMargin, 50000);
  });

  it("resolveTxLivePnl giữ snapshot giá cũ khi món còn trên sổ", () => {
    const r = resolveTxLivePnl(
      {
        amount: 10000,
        items: [
          {
            productId: "tra",
            qty: 2,
            unitPrice: 10000,
            unitCost: 3000,
            lineRevenue: 20000,
            lineCogs: 6000,
          },
        ],
      },
      catalogNow
    );
    assert.equal(r.revenue, 20000);
    assert.equal(r.cogs, 6000);
    assert.equal(r.source, "snapshotted");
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
    assert.equal(r.source, "snapshotted");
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
