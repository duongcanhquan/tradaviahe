import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildInventoryExportRows,
  inventoryExportFilename,
  inventoryRowsToCsv,
  inventoryRowsToPrintHtml,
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

  it("csv uses semicolon columns + BOM", () => {
    const rows = buildInventoryExportRows(products);
    const csv = inventoryRowsToCsv(rows, {
      exportedAt: new Date("2026-04-15T08:30:00"),
    });
    assert.ok(csv.startsWith("\uFEFF"));
    assert.match(csv, /Tên hàng;Loại;Đơn vị;Tồn \(SL\);Giá nhập;Giá trị tồn/);
    assert.match(csv, /Trà túi;Nguyên liệu;gói;12;1000;12000/);
    assert.match(csv, /Tổng giá trị;52000/);
  });

  it("print html has bordered table cells + escaped names", () => {
    const rows = buildInventoryExportRows([
      {
        id: "x",
        name: 'Trà <đá> & "ngon"',
        kind: "ingredient",
        inStock: 2,
        cost: 500,
        unit: "ly",
        active: true,
      },
    ]);
    const html = inventoryRowsToPrintHtml(rows, {
      exportedAt: new Date("2026-04-15T08:30:00"),
    });
    assert.match(html, /<table>/);
    assert.match(html, /border: 1px solid/);
    assert.match(html, /Giá trị tồn/);
    assert.match(html, /Trà &lt;đá&gt; &amp; &quot;ngon&quot;/);
    assert.match(html, /window\.print/);
    assert.doesNotMatch(html, /Trà <đá>/);
  });

  it("filename stamp", () => {
    const name = inventoryExportFilename(new Date("2026-04-15T08:05:00"));
    assert.equal(name, "ton-kho-20260415-0805.csv");
    assert.equal(
      inventoryExportFilename(new Date("2026-04-15T08:05:00"), "pdf"),
      "ton-kho-20260415-0805.pdf"
    );
  });
});
