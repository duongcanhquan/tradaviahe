import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildInventoryExportRows,
  inventoryExportFilename,
  inventoryRowsToCsv,
  summarizeInventoryExport,
} from "./inventoryExport.js";

describe("inventoryExport", () => {
  const products = [
    {
      id: "a",
      name: "Trà túi",
      kind: "ingredient",
      inStock: 12,
      cost: 1000,
      price: 0,
      unit: "gói",
      active: true,
    },
    {
      id: "b",
      name: "Nước đóng chai",
      kind: "finished",
      costMode: "manual",
      inStock: 5,
      cost: 8000,
      price: 12000,
      packaging: { enabled: true, baseUnit: "chai" },
      units: [
        {
          id: "chai",
          label: "chai",
          factor: 1,
          sellPrice: 12000,
          sellCost: 8000,
          canSell: true,
          canReceive: true,
        },
        {
          id: "thung",
          label: "thùng",
          factor: 24,
          sellPrice: 240000,
          sellCost: 180000,
          canSell: true,
          canReceive: true,
        },
      ],
      active: true,
    },
    {
      id: "c",
      name: "Mì tô CT",
      kind: "finished",
      costMode: "recipe",
      recipe: [{ productId: "a", qty: 1 }],
      inStock: 99,
      cost: 0,
      active: true,
    },
    {
      id: "d",
      name: "Ẩn",
      kind: "ingredient",
      inStock: 1,
      cost: 1,
      active: false,
    },
  ];

  it("builds receivable rows only, sorted", () => {
    const rows = buildInventoryExportRows(products);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].name, "Trà túi");
    assert.equal(rows[0].qty, 12);
    assert.equal(rows[0].value, 12000);
    assert.equal(rows[1].name, "Nước đóng chai");
    assert.equal(rows[1].kindLabel, "Thành phẩm");
    assert.equal(rows[1].value, 40000);
  });

  it("summarizes totals", () => {
    const rows = buildInventoryExportRows(products);
    const s = summarizeInventoryExport(rows);
    assert.equal(s.skuCount, 2);
    assert.equal(s.totalQty, 17);
    assert.equal(s.totalValue, 52000);
  });

  it("csv has BOM + headers + detail", () => {
    const rows = buildInventoryExportRows(products);
    const csv = inventoryRowsToCsv(rows, {
      exportedAt: new Date("2026-04-15T08:30:00"),
    });
    assert.ok(csv.startsWith("\uFEFF"));
    assert.match(csv, /Tên hàng/);
    assert.match(csv, /Trà túi/);
    assert.match(csv, /Giá trị tồn/);
    assert.match(csv, /52000|52\.000/);
  });

  it("filename stamp", () => {
    const name = inventoryExportFilename(new Date("2026-04-15T08:05:00"));
    assert.equal(name, "ton-kho-20260415-0805.csv");
  });
});
