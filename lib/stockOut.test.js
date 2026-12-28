import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  STOCK_OUT_REASONS,
  assertStockOutInput,
  buildStockOutLine,
  staffSaleItems,
  stockOutReasonLabel,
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

  it("chỉ còn 3 lý do, chủ dùng cũ gộp vào nhân viên", () => {
    assert.deepEqual(
      STOCK_OUT_REASONS.map((r) => r.id),
      ["staff_meal", "hospitality", "spoilage"]
    );
    assert.equal(stockOutReasonLabel("owner_use"), "Nhân viên sử dụng");
  });

  it("nhân viên sử dụng: phải có tên, trả đủ giá gốc", () => {
    const lines = [buildStockOutLine(sting, 1, byId)];
    assert.throws(
      () => assertStockOutInput({ reason: "staff_meal", lines }),
      /tên người/
    );
    const checked = assertStockOutInput({
      reason: "staff_meal",
      takenBy: "Lan",
      lines,
    });
    assert.equal(checked.totalCost, 8000);
    assert.equal(checked.paidAmount, 8000);
  });

  it("nhân viên trả tiền thì phiếu lớn không bắt ghi chú", () => {
    const lines = [buildStockOutLine(sting, 30, byId)];
    assert.doesNotThrow(() =>
      assertStockOutInput({ reason: "staff_meal", takenBy: "Lan", lines })
    );
  });

  it("bill bán cho nhân viên: doanh thu = giá vốn, lãi 0", () => {
    const [item] = staffSaleItems([buildStockOutLine(sting, 2, byId)]);
    assert.equal(item.unitPrice, 8000);
    assert.equal(item.lineRevenue, 16000);
    assert.equal(item.lineCogs, 16000);
  });

  it("ngoại giao phải ghi rõ, không thu tiền", () => {
    const lines = [buildStockOutLine(sting, 1, byId)];
    assert.throws(
      () => assertStockOutInput({ reason: "hospitality", lines }),
      /ghi rõ/
    );
    const checked = assertStockOutInput({
      reason: "hospitality",
      note: "Biếu đối tác dịp Tết",
      lines,
    });
    assert.equal(checked.paidAmount, 0);
  });

  it("phiếu lớn bắt buộc ghi chú khi hủy hàng", () => {
    const lines = [buildStockOutLine(sting, 30, byId)];
    assert.throws(
      () => assertStockOutInput({ reason: "spoilage", lines }),
      /Phiếu lớn/
    );
  });

  it("tổng hợp: tiền nhân viên đã trả không tính là mất", () => {
    const sum = summarizeStockOuts([
      { reason: "staff_meal", takenBy: "Lan", totalCost: 20000, paidAmount: 20000 },
      { reason: "spoilage", totalCost: 15000 },
      { reason: "hospitality", totalCost: 40000 },
      { reason: "staff_meal", takenBy: "Lan", totalCost: 5000, voided: true },
      { reason: "owner_use", takenBy: "Quân", totalCost: 30000 },
    ]);
    assert.equal(sum.total, 85000);
    assert.equal(sum.paidTotal, 20000);
    assert.equal(sum.count, 4);
    assert.deepEqual(sum.byReason, {
      staff_meal: 50000,
      spoilage: 15000,
      hospitality: 40000,
    });
    assert.deepEqual(sum.lossByReason, {
      staff_meal: 30000,
      spoilage: 15000,
      hospitality: 40000,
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
      profitAfterLosses(500000, { stockOutTotal: 85000, stocktakeLoss: loss }),
      380000
    );
  });
});
