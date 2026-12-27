import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertStockOutInput,
  buildStockOutLine,
  isStockOutTarget,
  matchesStockOutSearch,
  profitAfterLosses,
  stepStockOutQty,
  stockOutDeltas,
  stocktakeLossValue,
  summarizeStockOuts,
} from "./stockOut.js";

const egg = {
  id: "egg",
  name: "Trứng gà",
  kind: "ingredient",
  unit: "quả",
  inStock: 30,
  cost: 3000,
};
const noodle = {
  id: "mi",
  name: "Mì tôm",
  kind: "ingredient",
  unit: "gói",
  inStock: 20,
  cost: 4000,
};
const sting = {
  id: "sting",
  name: "Sting",
  kind: "finished",
  costMode: "manual",
  unit: "chai",
  inStock: 24,
  cost: 8000,
  price: 15000,
};
const noodleEgg = {
  id: "mi-trung",
  name: "Mì tôm 2 trứng",
  kind: "finished",
  costMode: "recipe",
  unit: "suất",
  price: 25000,
  cost: 10000,
  recipe: [
    { productId: "mi", qty: 1 },
    { productId: "egg", qty: 2 },
  ],
};
const byId = { egg, mi: noodle, sting, "mi-trung": noodleEgg };

describe("xuất không bán", () => {
  it("chỉ món đang dùng là xuất được", () => {
    assert.equal(isStockOutTarget(egg), true);
    assert.equal(isStockOutTarget(sting), true);
    assert.equal(isStockOutTarget({ ...egg, active: false }), false);
  });

  it("tìm món không cần gõ dấu", () => {
    assert.equal(matchesStockOutSearch(egg, "trung"), true);
    assert.equal(matchesStockOutSearch(egg, "TRỨNG"), true);
    assert.equal(matchesStockOutSearch({ name: "Đậu phụ" }, "dau"), true);
    assert.equal(matchesStockOutSearch(sting, "trung"), false);
    assert.equal(matchesStockOutSearch(egg, "  "), false);
  });

  it("nút +/− giữ số lẻ và không về 0", () => {
    assert.equal(stepStockOutQty("0.5", 1), 1.5);
    assert.equal(stepStockOutQty("2", -1), 1);
    assert.equal(stepStockOutQty("0.5", -1), 0.5);
    assert.equal(stepStockOutQty("", 1), 1);
    assert.equal(stepStockOutQty("", -1), 1);
  });

  it("hàng nhập tính theo giá vốn lúc xuất, trừ chính món", () => {
    const line = buildStockOutLine(sting, "2", byId);
    assert.equal(line.unitCost, 8000);
    assert.equal(line.lineCost, 16000);
    assert.deepEqual(stockOutDeltas([line], byId), { sting: -2 });
  });

  it("món công thức trừ nguyên liệu, giá vốn theo CT", () => {
    const line = buildStockOutLine(noodleEgg, 1, byId);
    assert.equal(line.unitCost, 10000);
    assert.deepEqual(stockOutDeltas([line], byId), { mi: -1, egg: -2 });
  });

  it("hủy trứng hỏng theo số quả", () => {
    const line = buildStockOutLine(egg, "5", byId);
    assert.equal(line.lineCost, 15000);
    assert.deepEqual(stockOutDeltas([line], byId), { egg: -5 });
  });

  it("số lượng 0 hoặc sai thì chặn", () => {
    assert.throws(() => buildStockOutLine(egg, "0", byId));
    assert.throws(() => buildStockOutLine(egg, "abc", byId));
  });

  it("NV ăn phải có tên người, chủ dùng phải ghi rõ", () => {
    const lines = [buildStockOutLine(sting, 1, byId)];
    assert.throws(
      () => assertStockOutInput({ reason: "staff_meal", lines }),
      /tên người/
    );
    assert.equal(
      assertStockOutInput({ reason: "staff_meal", takenBy: "Lan", lines })
        .totalCost,
      8000
    );
    assert.throws(
      () =>
        assertStockOutInput({ reason: "owner_use", takenBy: "Quân", lines }),
      /ghi rõ/
    );
    assert.doesNotThrow(() =>
      assertStockOutInput({
        reason: "owner_use",
        takenBy: "Quân",
        note: "Mang về tiếp đối tác",
        lines,
      })
    );
  });

  it("phiếu lớn bắt buộc ghi chú dù là hủy hàng", () => {
    const lines = [buildStockOutLine(sting, 30, byId)];
    assert.throws(
      () => assertStockOutInput({ reason: "spoilage", lines }),
      /Phiếu lớn/
    );
  });

  it("tổng hợp bỏ phiếu đã hủy, tách lý do và người", () => {
    const sum = summarizeStockOuts([
      { reason: "staff_meal", takenBy: "Lan", totalCost: 20000 },
      { reason: "spoilage", totalCost: 15000 },
      { reason: "staff_meal", takenBy: "Lan", totalCost: 5000, voided: true },
      { reason: "owner_use", takenBy: "Quân", totalCost: 30000 },
    ]);
    assert.equal(sum.total, 65000);
    assert.equal(sum.count, 3);
    assert.deepEqual(sum.byReason, {
      staff_meal: 20000,
      spoilage: 15000,
      owner_use: 30000,
    });
    assert.deepEqual(sum.byPerson, { Lan: 20000, "Quân": 30000 });
  });

  it("hao hụt kiểm kho = thiếu − thừa, trừ vào lãi gộp", () => {
    const loss = stocktakeLossValue([
      { shortageValue: 50000, surplusValue: 10000 },
      { shortageValue: 0, surplusValue: 5000 },
    ]);
    assert.equal(loss, 35000);
    assert.equal(
      profitAfterLosses(500000, { stockOutTotal: 65000, stocktakeLoss: loss }),
      400000
    );
  });
});
