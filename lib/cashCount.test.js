import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertCashCountInput,
  cashCountDiff,
  CASH_COUNT_WARN_DIFF,
} from "./cashCountMath.js";

describe("cash count / chốt ca", () => {
  it("diff = đếm − két sổ", () => {
    assert.equal(cashCountDiff(100000, 98000), -2000);
    assert.equal(cashCountDiff(100000, 105000), 5000);
  });

  it("lệch lớn bắt buộc ghi chú", () => {
    assert.throws(
      () =>
        assertCashCountInput({
          expected: 100000,
          counted: 100000 - CASH_COUNT_WARN_DIFF,
          note: "ngắn",
        }),
      /Lệch/
    );
    const ok = assertCashCountInput({
      expected: 100000,
      counted: 70000,
      note: "Thiếu tiền sau ca tối",
    });
    assert.equal(ok.diff, -30000);
    assert.equal(ok.note, "Thiếu tiền sau ca tối");
  });

  it("khớp hoặc lệch nhỏ không bắt note", () => {
    const ok = assertCashCountInput({
      expected: 50000,
      counted: 50000,
      note: "",
    });
    assert.equal(ok.diff, 0);
  });
});
