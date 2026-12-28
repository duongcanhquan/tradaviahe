import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeProductUnits,
  normalizeUnitsForSave,
  toBaseQty,
  defaultReceiveUnit,
  assertCanSellStock,
  deriveReceiveCostUpdate,
  planReleaseInventoryReceiveMoney,
  planVoidInventoryReceive,
  buildIngredientPackUnits,
  buildRetailPackPreset,
  defaultIngredientPackHint,
  catalogReceiveUnitPrice,
  receiveUnitChoices,
  receiveUnitNeedsPackFactor,
  withReceivePack,
  applyCatalogPricesToUnits,
} from "./packaging.js";
import {
  buildSaleLineFromProduct,
  sumSaleCogs,
  isCountableCogsStatus,
  resolveTxCogs,
  estimateLineCogs,
  resolveSellUnitCost,
} from "./cogs.js";
import { computeRecipeCost } from "./recipe.js";
import {
  checkStockDeltas,
  estimateRecipeServingsLeft,
  stockDeltasForSaleItems,
} from "./stock.js";

const medicine = {
  id: "p1",
  name: "Thuốc X",
  unit: "bao",
  price: 25000,
  cost: 18000,
  inStock: 20,
  costMode: "manual",
  packaging: { enabled: true, baseUnit: "bao" },
  units: [
    {
      id: "bao",
      label: "bao",
      factor: 1,
      sellPrice: 25000,
      sellCost: 18000,
      canSell: true,
      canReceive: true,
    },
    {
      id: "cay",
      label: "cây",
      factor: 10,
      sellPrice: 220000,
      sellCost: 180000,
      canSell: true,
      canReceive: true,
    },
  ],
};

describe("packaging", () => {
  it("toBaseQty cây × 2 = 20 bao", () => {
    const u = normalizeProductUnits(medicine).units.find((x) => x.id === "cay");
    assert.equal(toBaseQty(2, u), 20);
  });

  it("defaultReceiveUnit prefers largest factor", () => {
    assert.equal(defaultReceiveUnit(medicine).id, "cay");
  });

  it("assertCanSellStock blocks oversell", () => {
    assert.throws(() => assertCanSellStock(medicine, "cay", 3));
  });

  it("buildIngredientPackUnits 1 thùng = 30 gói", () => {
    const pack = buildIngredientPackUnits({
      baseUnit: "gói",
      packLabel: "thùng",
      packFactor: 30,
      baseCost: 4000,
    });
    assert.equal(pack.packaging.enabled, true);
    assert.equal(pack.units.find((u) => u.factor === 1).label, "gói");
    assert.equal(pack.units.find((u) => u.factor === 30).label, "thùng");
    assert.equal(pack.units.find((u) => u.factor === 30).sellCost, 120000);
    assert.equal(pack.units.find((u) => u.factor === 1).canSell, false);
  });

  it("buildIngredientPackUnits AVIA chai bán lẻ", () => {
    const pack = buildIngredientPackUnits({
      baseUnit: "chai",
      packLabel: "thùng",
      packFactor: 24,
      baseCost: 5000,
      canSell: true,
      sellPrice: 8000,
    });
    const chai = pack.units.find((u) => u.factor === 1);
    assert.equal(chai.canSell, true);
    assert.equal(chai.sellPrice, 8000);
    assert.equal(chai.sellCost, 5000);
  });

  it("defaultIngredientPackHint theo đơn vị gốc", () => {
    assert.deepEqual(defaultIngredientPackHint("gói"), {
      packLabel: "thùng",
      packFactor: "30",
    });
    assert.deepEqual(defaultIngredientPackHint("g"), {
      packLabel: "kg",
      packFactor: "1000",
    });
    assert.deepEqual(defaultIngredientPackHint("chai"), {
      packLabel: "thùng",
      packFactor: "24",
    });
    assert.deepEqual(defaultIngredientPackHint("bao"), {
      packLabel: "cây thuốc",
      packFactor: "10",
    });
    assert.deepEqual(defaultIngredientPackHint("bao thuốc"), {
      packLabel: "cây thuốc",
      packFactor: "10",
    });
  });

  it("receiveUnitChoices thuốc: bao + cây thuốc (kiện không gắn sẵn hệ số)", () => {
    const choices = receiveUnitChoices({
      unit: "bao",
      cost: 18000,
      packaging: { enabled: false },
    });
    assert.ok(choices.some((u) => u.factor === 1 && u.label === "bao"));
    const cay = choices.find((u) => u.label === "cây thuốc");
    assert.equal(cay.factor, 0);
    assert.equal(cay.needsPackFactor, true);
  });

  it("receiveUnitChoices luôn có gốc + thùng (thùng để trống hệ số)", () => {
    const choices = receiveUnitChoices({
      unit: "chai",
      cost: 5000,
      packaging: { enabled: false },
    });
    assert.ok(choices.some((u) => u.factor === 1 && u.label === "chai"));
    const thung = choices.find((u) => u.label === "thùng");
    assert.ok(thung);
    assert.equal(thung.factor, 0);
    assert.equal(thung.needsPackFactor, true);
  });

  it("catalogReceiveUnitPrice ưu tiên sellCost kiện, không thì cost × factor", () => {
    assert.equal(
      catalogReceiveUnitPrice(
        { cost: 1000 },
        { sellCost: 24000, factor: 24 }
      ),
      24000
    );
    assert.equal(
      catalogReceiveUnitPrice({ cost: 1000 }, { factor: 24 }),
      24000
    );
    assert.equal(catalogReceiveUnitPrice({ cost: 5000 }, { factor: 1 }), 5000);
  });

  it("receiveUnitNeedsPackFactor: lẻ false, kiện / thiếu hệ số = true", () => {
    assert.equal(
      receiveUnitNeedsPackFactor({ factor: 1, needsPackFactor: false }),
      false
    );
    assert.equal(
      receiveUnitNeedsPackFactor({ factor: 24, needsPackFactor: false }),
      true
    );
    assert.equal(
      receiveUnitNeedsPackFactor({ factor: 0, needsPackFactor: true }),
      true
    );
  });

  it("buildRetailPackPreset thuốc bao + cây bán cả hai", () => {
    const pack = buildRetailPackPreset({
      baseUnit: "bao",
      packLabel: "cây",
      packFactor: 10,
      retailPrice: 25000,
      packPrice: 230000,
      baseCost: 18000,
      canSellPack: true,
    });
    assert.equal(pack.packaging.enabled, true);
    assert.equal(pack.units.length, 2);
    const bao = pack.units.find((u) => u.factor === 1);
    const cay = pack.units.find((u) => u.factor === 10);
    assert.equal(bao.sellPrice, 25000);
    assert.equal(bao.canSell, true);
    assert.equal(bao.canReceive, true);
    assert.equal(cay.sellPrice, 230000);
    assert.equal(cay.canSell, true);
    assert.equal(cay.canReceive, true);
  });

  it("withReceivePack 1 thùng = 24 chai", () => {
    const { product, unitId } = withReceivePack(
      { name: "AVIA", unit: "chai", cost: 5000, kind: "finished", price: 8000 },
      { unitLabel: "thùng", packFactor: 24 }
    );
    assert.equal(product.packaging.enabled, true);
    const pack = product.units.find((u) => u.id === unitId);
    assert.equal(pack.factor, 24);
    assert.equal(pack.label, "thùng");
  });

  it("withReceivePack keeps existing cây canSell/sellPrice", () => {
    const existing = {
      name: "Thuốc",
      unit: "bao",
      cost: 18000,
      price: 25000,
      packaging: { enabled: true, baseUnit: "bao" },
      units: [
        {
          id: "bao",
          label: "bao",
          factor: 1,
          sellPrice: 25000,
          sellCost: 18000,
          canSell: true,
          canReceive: true,
        },
        {
          id: "cay",
          label: "cây",
          factor: 10,
          sellPrice: 220000,
          sellCost: 180000,
          canSell: true,
          canReceive: true,
        },
      ],
    };
    const { product, unitId } = withReceivePack(existing, {
      unitLabel: "cây",
      packFactor: 10,
    });
    assert.equal(unitId, "cay");
    const cay = product.units.find((u) => u.id === "cay");
    assert.equal(cay.canSell, true);
    assert.equal(cay.sellPrice, 220000);
    assert.equal(product.units.length, 2);
  });

  it("assertCanSellStock skips finished recipe stock", () => {
    assert.equal(
      assertCanSellStock(
        {
          ...medicine,
          costMode: "recipe",
          inStock: 0,
          recipe: [{ productId: "tea", qty: 1 }],
        },
        "bao",
        2
      ),
      true
    );
  });
});

describe("normalizeUnitsForSave", () => {
  it("syncs price/cost/unit from factor-1 unit", () => {
    const out = normalizeUnitsForSave({
      costMode: "manual",
      unit: "bao",
      price: 999,
      cost: 888,
      packaging: { enabled: true, baseUnit: "bao" },
      units: [
        {
          id: "bao",
          label: "bao",
          factor: 1,
          sellPrice: 25000,
          sellCost: 18000,
          canSell: true,
          canReceive: true,
        },
        {
          id: "cay",
          label: "cây",
          factor: 10,
          sellPrice: 220000,
          sellCost: 180000,
          canSell: true,
          canReceive: true,
        },
      ],
    });
    assert.equal(out.price, 25000);
    assert.equal(out.cost, 18000);
    assert.equal(out.unit, "bao");
    assert.equal(out.packaging.baseUnit, "bao");
    assert.equal(out.units.length, 2);
  });

  it("rejects recipe + packaging enabled", () => {
    assert.throws(() =>
      normalizeUnitsForSave({
        costMode: "recipe",
        packaging: { enabled: true },
        units: [{ id: "ly", label: "ly", factor: 1, sellPrice: 5000 }],
      })
    );
  });

  it("requires factor-1 unit when enabled", () => {
    assert.throws(() =>
      normalizeUnitsForSave({
        costMode: "manual",
        packaging: { enabled: true },
        units: [{ id: "cay", label: "cây", factor: 10, sellPrice: 220000 }],
      })
    );
  });

  it("skips when packaging key absent", () => {
    assert.deepEqual(
      normalizeUnitsForSave({ costMode: "manual", price: 100, unit: "cái" }),
      { stripPackaging: false, skip: true }
    );
  });

  it("strips packaging on explicit disable", () => {
    assert.deepEqual(normalizeUnitsForSave({ packaging: { enabled: false } }), {
      stripPackaging: false,
      packaging: { enabled: false, baseUnit: "cái" },
      units: [],
      price: 0,
      cost: 0,
      unit: "cái",
    });
  });

  it("syncs packaging when enabled", () => {
    const out = normalizeUnitsForSave({
      costMode: "manual",
      packaging: { enabled: true, baseUnit: "bao" },
      units: [
        {
          id: "bao",
          label: "bao",
          factor: 1,
          sellPrice: 25000,
          sellCost: 18000,
        },
      ],
    });
    assert.equal(out.packaging.enabled, true);
    assert.equal(out.units.length, 1);
    assert.equal(out.price, 25000);
  });

  it("sửa giá trên form kho ghi vào đơn vị gốc, không giữ giá cũ", () => {
    const units = applyCatalogPricesToUnits(
      [
        {
          id: "lon",
          label: "lon",
          factor: 1,
          sellPrice: 150000,
          sellCost: 100000,
          canSell: true,
        },
        {
          id: "thung",
          label: "thùng",
          factor: 24,
          sellPrice: 3600000,
          sellCost: 2400000,
          canSell: true,
        },
      ],
      { cost: 120000, price: 160000, previousPrice: 150000 }
    );
    const saved = normalizeUnitsForSave({
      costMode: "manual",
      price: 160000,
      cost: 120000,
      packaging: { enabled: true, baseUnit: "lon" },
      units,
    });
    assert.equal(saved.price, 160000);
    assert.equal(saved.cost, 120000);
    assert.equal(saved.units[0].sellPrice, 160000);
    assert.equal(saved.units[1].sellPrice, 3840000);
  });
});

describe("cogs", () => {
  it("snapshots independent sellCost for cây", () => {
    const line = buildSaleLineFromProduct(medicine, { qty: 1, unitId: "cay" });
    assert.equal(line.baseQty, 10);
    assert.equal(line.unitPrice, 220000);
    assert.equal(line.unitCost, 180000);
    assert.equal(line.lineCogs, 180000);
  });

  it("sumSaleCogs", () => {
    const lines = [
      buildSaleLineFromProduct(medicine, { qty: 1, unitId: "bao" }),
      buildSaleLineFromProduct(medicine, { qty: 1, unitId: "cay" }),
    ];
    const s = sumSaleCogs(lines);
    assert.equal(s.cogsTotal, 18000 + 180000);
    assert.equal(s.revenue, 25000 + 220000);
  });
});

describe("stock", () => {
  it("checkStockDeltas blocks negative stock", () => {
    assert.throws(() =>
      checkStockDeltas(
        {
          p1: { inStock: 2, name: "Thuốc X" },
        },
        {
          p1: -3,
        }
      )
    );
  });

  it("stockDeltasForSaleItems uses baseQty for non-recipe", () => {
    const line = buildSaleLineFromProduct(medicine, { qty: 2, unitId: "cay" });
    const deltas = stockDeltasForSaleItems([line], -1);
    assert.equal(deltas.p1, -20);
  });

  it("stockDeltasForSaleItems falls back to qty × unitFactor", () => {
    const deltas = stockDeltasForSaleItems(
      [{ productId: "p1", qty: 2, unitFactor: 10, costMode: "manual" }],
      -1
    );
    assert.equal(deltas.p1, -20);
  });

  it("stockDeltasForSaleItems recipe branch ignores baseQty", () => {
    const deltas = stockDeltasForSaleItems(
      [
        {
          productId: "drink",
          qty: 2,
          baseQty: 999,
          costMode: "recipe",
          recipe: [{ productId: "tea", qty: 5, phase: "serve" }],
        },
      ],
      -1
    );
    assert.equal(deltas.drink, undefined);
    assert.equal(deltas.tea, -10);
  });

  it("món pha lồng nhau trừ nguyên liệu và hàng bán nguyên, không trừ món pha", () => {
    const deltas = stockDeltasForSaleItems(
      [
        {
          productId: "pho",
          qty: 2,
          costMode: "recipe",
          recipe: [{ productId: "mi-goi", qty: 1, baseQty: 1, phase: "serve" }],
        },
      ],
      -1,
      {
        "mi-goi": {
          kind: "finished",
          costMode: "recipe",
          recipe: [
            { productId: "egg", qty: 1, baseQty: 1 },
            { productId: "noodle", qty: 1, baseQty: 1 },
          ],
        },
        egg: { kind: "ingredient", name: "Trứng", inStock: 500 },
        noodle: {
          kind: "finished",
          costMode: "manual",
          recipe: [],
          name: "Mì gói",
          inStock: 40,
        },
      }
    );
    assert.equal(deltas.pho, undefined);
    assert.equal(deltas["mi-goi"], undefined);
    assert.equal(deltas.egg, -2);
    assert.equal(deltas.noodle, -2);
  });

  it("estimateRecipeServingsLeft theo tồn NL", () => {
    const productsById = {
      tra: {
        id: "tra",
        costMode: "recipe",
        recipe: [{ productId: "la", qty: 2, baseQty: 2 }],
        estimatedServings: 1,
      },
      la: { id: "la", inStock: 10, costMode: "manual" },
    };
    assert.equal(
      estimateRecipeServingsLeft(productsById.tra, productsById),
      5
    );
    productsById.la.inStock = 0;
    assert.equal(
      estimateRecipeServingsLeft(productsById.tra, productsById),
      0
    );
  });

  it("estimateRecipeServingsLeft bỏ qua NL thiếu trên máy (không báo hết oan)", () => {
    const productsById = {
      mi: {
        id: "mi",
        costMode: "recipe",
        recipe: [
          { productId: "goi-mi", qty: 1, baseQty: 1 },
          { productId: "da-xoa", qty: 1, baseQty: 1 },
        ],
      },
      "goi-mi": { id: "goi-mi", name: "Gói mì", inStock: 20, costMode: "manual" },
    };
    assert.equal(estimateRecipeServingsLeft(productsById.mi, productsById), 20);
  });

  it("stockDeltasForSaleItems ignores virtual recipe lines", () => {
    const deltas = stockDeltasForSaleItems(
      [
        {
          productId: "dish",
          qty: 1,
          costMode: "recipe",
          recipe: [
            { productId: "noodle", qty: 1, phase: "serve" },
            {
              virtual: true,
              name: "Đá",
              qty: 1,
              unitCost: 200,
              phase: "serve",
            },
          ],
        },
      ],
      -1
    );
    assert.equal(deltas.noodle, -1);
    assert.equal(Object.keys(deltas).includes(""), false);
    assert.equal(deltas["Đá"], undefined);
  });
});

describe("deriveReceiveCostUpdate", () => {
  it("splits carton price into base unit cost when no stock", () => {
    const product = {
      id: "noodle",
      cost: 3500,
      inStock: 0,
      unit: "gói",
      packaging: { enabled: true, baseUnit: "gói" },
      units: [
        {
          id: "goi",
          label: "gói",
          factor: 1,
          sellPrice: 5000,
          sellCost: 3500,
          canSell: true,
          canReceive: true,
        },
        {
          id: "thung",
          label: "thùng",
          factor: 30,
          sellPrice: 140000,
          sellCost: 105000,
          canSell: false,
          canReceive: true,
        },
      ],
    };
    const thung = product.units[1];
    const result = deriveReceiveCostUpdate(product, {
      unit: thung,
      receiveQty: 1,
      unitReceivePrice: 120000,
    });
    assert.equal(result.baseQty, 30);
    assert.equal(result.amount, 120000);
    assert.equal(result.baseUnitCost, 4000);
    assert.equal(result.purchaseBaseUnitCost, 4000);
    assert.equal(result.costMethod, "purchase");
    assert.equal(result.productPatch.cost, 4000);
    const goi = result.productPatch.units.find((u) => u.factor === 1);
    const pack = result.productPatch.units.find((u) => u.id === "thung");
    assert.equal(goi.sellCost, 4000);
    assert.equal(pack.sellCost, 120000);
  });

  it("factor 1 uses unit price as cost when no stock", () => {
    const product = { id: "egg", cost: 2000, inStock: 0, unit: "quả", units: [] };
    const unit = {
      id: "base",
      label: "quả",
      factor: 1,
      sellCost: 2000,
      canReceive: true,
    };
    const result = deriveReceiveCostUpdate(product, {
      unit,
      receiveQty: 10,
      unitReceivePrice: 2500,
    });
    assert.equal(result.baseQty, 10);
    assert.equal(result.baseUnitCost, 2500);
    assert.equal(result.costMethod, "purchase");
    assert.equal(result.productPatch.cost, 2500);
  });

  it("blends weighted average with remaining stock", () => {
    const product = {
      id: "cig",
      cost: 20000,
      inStock: 10,
      unit: "bao",
      packaging: { enabled: true, baseUnit: "bao" },
      units: [
        {
          id: "bao",
          label: "bao",
          factor: 1,
          sellPrice: 25000,
          sellCost: 20000,
          canSell: true,
          canReceive: true,
        },
        {
          id: "cay",
          label: "cây",
          factor: 10,
          sellPrice: 230000,
          sellCost: 200000,
          canSell: true,
          canReceive: true,
        },
      ],
    };
    const result = deriveReceiveCostUpdate(product, {
      unit: product.units[0],
      receiveQty: 10,
      unitReceivePrice: 16000,
    });
    // (10*20000 + 10*16000) / 20 = 18000
    assert.equal(result.costMethod, "wac");
    assert.equal(result.baseUnitCost, 18000);
    assert.equal(result.purchaseBaseUnitCost, 16000);
    assert.equal(result.priorQty, 10);
    assert.equal(result.priorCost, 20000);
    assert.equal(result.productPatch.cost, 18000);
    assert.equal(
      result.productPatch.units.find((u) => u.id === "bao").sellCost,
      18000
    );
    assert.equal(
      result.productPatch.units.find((u) => u.id === "cay").sellCost,
      180000
    );
  });

  it("WAC when receiving carton over remaining packs", () => {
    const product = {
      id: "noodle",
      cost: 3500,
      inStock: 30,
      unit: "gói",
      packaging: { enabled: true, baseUnit: "gói" },
      units: [
        {
          id: "goi",
          label: "gói",
          factor: 1,
          sellPrice: 5000,
          sellCost: 3500,
          canSell: true,
          canReceive: true,
        },
        {
          id: "thung",
          label: "thùng",
          factor: 30,
          sellPrice: 140000,
          sellCost: 105000,
          canSell: false,
          canReceive: true,
        },
      ],
    };
    const result = deriveReceiveCostUpdate(product, {
      unit: product.units[1],
      receiveQty: 1,
      unitReceivePrice: 120000,
    });
    // (30*3500 + 120000) / 60 = 3750
    assert.equal(result.costMethod, "wac");
    assert.equal(result.baseQty, 30);
    assert.equal(result.purchaseBaseUnitCost, 4000);
    assert.equal(result.baseUnitCost, 3750);
    assert.equal(
      result.productPatch.units.find((u) => u.id === "thung").sellCost,
      112500
    );
  });

  it("treats negative stock as zero for WAC", () => {
    const product = { id: "x", cost: 5000, inStock: -3, unit: "cái" };
    const unit = { id: "base", label: "cái", factor: 1, canReceive: true };
    const result = deriveReceiveCostUpdate(product, {
      unit,
      receiveQty: 5,
      unitReceivePrice: 4000,
    });
    assert.equal(result.costMethod, "purchase");
    assert.equal(result.baseUnitCost, 4000);
  });
});

describe("planVoidInventoryReceive", () => {
  const packed = {
    id: "noodle",
    cost: 3500,
    inStock: 30,
    unit: "gói",
    packaging: { enabled: true, baseUnit: "gói" },
    units: [
      { id: "goi", label: "gói", factor: 1, sellCost: 3500 },
      { id: "thung", label: "thùng", factor: 30, sellCost: 105000 },
    ],
  };

  it("trả đúng tồn và giá vốn khi chưa phát sinh sau phiếu", () => {
    const received = deriveReceiveCostUpdate(packed, {
      unit: packed.units[1],
      receiveQty: 1,
      unitReceivePrice: 120000,
    });
    const after = {
      ...packed,
      inStock: packed.inStock + received.baseQty,
      cost: received.baseUnitCost,
      ...received.productPatch,
    };
    const voided = planVoidInventoryReceive(after, {
      baseQty: received.baseQty,
      amount: received.amount,
      priorCost: received.priorCost,
      qtyAfter: after.inStock,
      baseUnitCost: received.baseUnitCost,
    });
    assert.equal(voided.nextQty, 30);
    assert.equal(voided.nextCost, 3500);
    assert.equal(
      voided.productPatch.units.find((u) => u.id === "thung").sellCost,
      105000
    );
  });

  it("rút tiền phiếu khỏi giá vốn khi đã nhập thêm sau đó", () => {
    const later = {
      ...packed,
      inStock: 60,
      cost: 2000,
    };
    const voided = planVoidInventoryReceive(later, {
      baseQty: 10,
      amount: 20000,
      qtyAfter: 40,
      baseUnitCost: 1500,
    });
    assert.equal(voided.nextQty, 50);
    assert.equal(voided.nextCost, 2000);
  });

  it("từ chối khi tồn không còn đủ số đã nhập", () => {
    assert.throws(
      () =>
        planVoidInventoryReceive(
          { ...packed, inStock: 5, cost: 3500 },
          { baseQty: 30, amount: 120000, priorCost: 3500 }
        ),
      /Không đủ tồn/
    );
  });

  it("hủy được khi Admin đã hạ giá vốn sau phiếu (trứng 2460 → 2400)", () => {
    const egg = { id: "egg", cost: 2400, inStock: 300, unit: "quả" };
    const voided = planVoidInventoryReceive(egg, {
      baseQty: 300,
      amount: 738000,
      priorCost: 2460,
      qtyAfter: 300,
      baseUnitCost: 2460,
    });
    assert.equal(voided.nextQty, 0);
    assert.equal(voided.removeQty, 300);
    assert.equal(voided.nextCost, 2460);
  });

  it("hủy được khi giá trị tồn hụt nhưng còn đủ số lượng", () => {
    const egg = { id: "egg", cost: 2400, inStock: 305, unit: "quả" };
    const voided = planVoidInventoryReceive(egg, {
      baseQty: 300,
      amount: 738000,
      priorCost: 2460,
      qtyAfter: 310,
      baseUnitCost: 2460,
    });
    assert.equal(voided.nextQty, 5);
    assert.equal(voided.nextCost, 2460);
  });

  it("xóa phiếu khi đã bán bớt → trừ hết phần còn lại, không giữ tồn ảo", () => {
    const plan = planReleaseInventoryReceiveMoney(
      { id: "egg", cost: 2400, inStock: 280, unit: "quả" },
      { baseQty: 300, priorCost: 2460 }
    );
    assert.equal(plan.removeQty, 280);
    assert.equal(plan.nextQty, 0);
    assert.equal(plan.nextCost, 2460);
  });

  it("xóa dòng tiền vẫn trả giá vốn về trước phiếu", () => {
    const plan = planReleaseInventoryReceiveMoney(
      { ...packed, inStock: 5, cost: 150000 },
      { priorCost: 1500 }
    );
    assert.equal(plan.restoreCost, true);
    assert.equal(plan.nextCost, 1500);
    assert.equal(plan.productPatch.cost, 1500);
  });
});

describe("pnl", () => {
  it("isCountableCogsStatus accepts live|snapshotted|estimated", () => {
    assert.equal(isCountableCogsStatus("live"), true);
    assert.equal(isCountableCogsStatus("snapshotted"), true);
    assert.equal(isCountableCogsStatus("estimated"), true);
    assert.equal(isCountableCogsStatus("unknown"), false);
    assert.equal(isCountableCogsStatus(""), false);
  });

  it("estimates COGS for legacy POS lines from product cost", () => {
    const productsById = {
      p1: {
        id: "p1",
        name: "Trà",
        cost: 3000,
        price: 10000,
        costMode: "manual",
      },
    };
    const lineCogs = estimateLineCogs(
      { productId: "p1", qty: 2, unitPrice: 10000 },
      productsById
    );
    assert.equal(lineCogs, 6000);

    const r = resolveTxCogs(
      {
        items: [{ productId: "p1", qty: 2, unitPrice: 10000 }],
      },
      productsById
    );
    assert.equal(r.amount, 6000);
    assert.equal(r.source, "live");
  });

  it("resolveTxCogs giữ giá vốn lúc bán khi Admin đổi cost sau đó", () => {
    const productsById = {
      p1: {
        id: "p1",
        name: "Trà",
        cost: 5000,
        price: 10000,
        costMode: "manual",
      },
    };
    const r = resolveTxCogs(
      {
        cogsStatus: "snapshotted",
        cogsTotal: 6000,
        items: [
          {
            productId: "p1",
            qty: 2,
            unitCost: 3000,
            lineCogs: 6000,
            unitPrice: 10000,
          },
        ],
      },
      productsById
    );
    assert.equal(r.amount, 6000);
    assert.equal(r.source, "snapshotted");
  });

  it("resolveSellUnitCost theo cost gốc dù sellCost kiện còn cũ", () => {
    const product = {
      id: "p1",
      cost: 5000,
      packaging: { enabled: true, baseUnit: "gói" },
      units: [
        { id: "goi", label: "gói", factor: 1, sellCost: 3000 },
        { id: "thung", label: "thùng", factor: 10, sellCost: 30000 },
      ],
    };
    assert.equal(resolveSellUnitCost(product, "goi"), 5000);
    assert.equal(resolveSellUnitCost(product, "thung"), 50000);
  });

  it("đổi cost sau khi bán → COGS phiếu giữ snapshot lúc bán", () => {
    const productsById = {
      p1: { id: "p1", cost: 4000, costMode: "manual", price: 10000 },
    };
    const tx = {
      type: "income",
      category: "bán hàng",
      source: "pos",
      amount: 20000,
      cogsStatus: "snapshotted",
      cogsTotal: 6000,
      items: [
        { productId: "p1", qty: 2, unitCost: 3000, lineCogs: 6000 },
      ],
    };
    const r = resolveTxCogs(tx, productsById);
    assert.equal(r.amount, 6000);
    assert.equal(r.source, "snapshotted");
    assert.equal(Number(tx.amount) - r.amount, 14000);
  });

  it("resolveTxCogs fallback snapshot khi món đã xóa", () => {
    const r = resolveTxCogs({
      cogsStatus: "snapshotted",
      cogsTotal: 12345,
      items: [{ productId: "gone", qty: 9, unitCost: 1, lineCogs: 9 }],
    });
    assert.equal(r.amount, 9);
    assert.equal(r.source, "snapshotted");
  });
});

describe("giá vốn kiện và công thức", () => {
  it("khi sellCost = 0 thì giá vốn kiện = cost × hệ số", () => {
    const product = {
      id: "p",
      cost: 10000,
      packaging: { enabled: true, baseUnit: "gói" },
      units: [
        { id: "goi", label: "gói", factor: 1, sellCost: 0 },
        { id: "thung", label: "thùng", factor: 12, sellCost: 0 },
      ],
    };
    assert.equal(resolveSellUnitCost(product, "goi"), 10000);
    assert.equal(resolveSellUnitCost(product, "thung"), 120000);
  });

  it("đơn vị lạ giữ baseQty đã lưu, không trừ kho bằng qty", () => {
    const productsById = {
      duong: { id: "duong", unit: "kg", cost: 20000, costMode: "manual" },
    };
    const cost = computeRecipeCost(
      [
        {
          productId: "duong",
          qty: 1,
          unitId: "muỗng",
          baseQty: 0.015,
          phase: "serve",
        },
      ],
      productsById
    );
    assert.equal(Math.round(cost), 300);
  });
});
