'use client';

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Building2,
  Loader2,
  Percent,
  QrCode,
  Save,
  Wallet,
} from "lucide-react";
import AppShell from "@/components/AppShell";
import ProtectedRoute from "@/components/ProtectedRoute";
import { SharedQrSheet } from "@/components/SharedQr";
import { FieldLabel } from "@/components/ui/MobileUI";
import { useToast } from "@/components/Toast";
import { useAuth } from "@/context/AuthContext";
import { DEFAULT_BANK } from "@/lib/bank";
import {
  DEFAULT_RELATION_FUND_PERCENT,
  saveBankAccount,
  saveRelationFundPercent,
  saveTillBaseline,
  subscribeGlobalSettings,
} from "@/lib/settings";
import { formatCurrency } from "@/lib/utils";

const SUGGESTED_TILL_BASELINE = { date: "2026-12-14", amount: "0" };

function FundSettingsContent() {
  const { showToast } = useToast();
  const { isSuperAdmin } = useAuth();
  const [tillMark, setTillMark] = useState(SUGGESTED_TILL_BASELINE);
  const [savedTillMark, setSavedTillMark] = useState(null);
  const [savingTill, setSavingTill] = useState(false);
  const [percent, setPercent] = useState(String(DEFAULT_RELATION_FUND_PERCENT));
  const [bank, setBank] = useState({
    bankBin: DEFAULT_BANK.bankBin,
    accountNumber: DEFAULT_BANK.accountNumber,
    accountName: DEFAULT_BANK.accountName.replace(/_/g, " "),
    bankName: DEFAULT_BANK.bankName,
  });
  const [loading, setLoading] = useState(true);
  const [savingFund, setSavingFund] = useState(false);
  const [savingBank, setSavingBank] = useState(false);
  const [previewQr, setPreviewQr] = useState(false);

  useEffect(() => {
    const unsub = subscribeGlobalSettings(
      (settings) => {
        setPercent(String(settings.relationFundPercent));
        setBank({
          bankBin: settings.bank.bankBin,
          accountNumber: settings.bank.accountNumber,
          accountName: settings.bank.accountName.replace(/_/g, " "),
          bankName: settings.bank.bankName,
        });
        setSavedTillMark(settings.tillBaseline);
        if (settings.tillBaseline) {
          setTillMark({
            date: settings.tillBaseline.date,
            amount: String(settings.tillBaseline.amount),
          });
        }
        setLoading(false);
      },
      (error) => {
        console.error(error);
        showToast("Không tải được cấu hình", "error");
        setLoading(false);
      }
    );
    return () => unsub();
  }, [showToast]);

  const handleSaveFund = async (e) => {
    e.preventDefault();
    const value = Number(percent);
    if (Number.isNaN(value) || value < 0 || value > 100) {
      showToast("Nhập tỷ lệ từ 0 đến 100", "error");
      return;
    }

    setSavingFund(true);
    try {
      const saved = await saveRelationFundPercent(value);
      setPercent(String(saved));
      showToast("Đã lưu cấu hình quỹ đối ngoại", "success");
    } catch (error) {
      console.error(error);
      showToast("Lưu cấu hình thất bại", "error");
    } finally {
      setSavingFund(false);
    }
  };

  const handleSaveTillMark = async (e) => {
    e.preventDefault();
    const amount = Number(tillMark.amount);
    if (!tillMark.date || Number.isNaN(amount) || amount < 0) {
      showToast("Chọn ngày mốc và nhập số tiền két (≥ 0)", "error");
      return;
    }
    const [y, m, d] = tillMark.date.split("-");
    const ok = window.confirm(
      `Đặt mốc két: đầu ngày ${d}/${m}/${y} két có ${formatCurrency(amount)}?\n\n` +
        "Két ở Quỹ quán, chốt ca và báo cáo sẽ chỉ cộng phiếu từ ngày này. " +
        "Phiếu trước mốc vẫn giữ trong sổ, không bị xóa."
    );
    if (!ok) return;

    setSavingTill(true);
    try {
      const saved = await saveTillBaseline({ date: tillMark.date, amount });
      setSavedTillMark(saved);
      showToast("Đã lưu mốc két tiền mặt", "success");
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Lưu mốc két thất bại", "error");
    } finally {
      setSavingTill(false);
    }
  };

  const handleClearTillMark = async () => {
    if (!window.confirm("Bỏ mốc két? Két sẽ tính lại từ phiếu đầu tiên.")) return;
    setSavingTill(true);
    try {
      await saveTillBaseline(null);
      setSavedTillMark(null);
      setTillMark(SUGGESTED_TILL_BASELINE);
      showToast("Đã bỏ mốc két", "success");
    } catch (error) {
      console.error(error);
      showToast("Bỏ mốc két thất bại", "error");
    } finally {
      setSavingTill(false);
    }
  };

  const handleSaveBank = async (e) => {
    e.preventDefault();
    if (!bank.accountNumber.trim() || !bank.accountName.trim()) {
      showToast("Nhập đủ số TK và tên chủ TK", "error");
      return;
    }

    setSavingBank(true);
    try {
      const saved = await saveBankAccount(bank);
      setBank({
        ...saved,
        accountName: saved.accountName.replace(/_/g, " "),
      });
      showToast("Đã lưu tài khoản QR chung", "success");
    } catch (error) {
      console.error(error);
      showToast("Lưu tài khoản thất bại", "error");
    } finally {
      setSavingBank(false);
    }
  };

  return (
    <AppShell title="Cấu hình" subtitle="Mốc két · QR · Quỹ đối ngoại">
      <Link
        href="/dashboard/monthly"
        className="touch-btn mb-6 h-12 w-full justify-start gap-2 bg-white px-4 text-sm font-semibold text-brand-800 ring-1 ring-slate-200"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Về tổng kết tháng
      </Link>

      <button
        type="button"
        onClick={() => setPreviewQr(true)}
        className="btn-primary mb-6 h-14"
      >
        <QrCode className="h-5 w-5" aria-hidden />
        Xem QR tài khoản chung
      </button>

      <section className="card-panel mb-6 space-y-4">
        <div className="flex items-center gap-2">
          <Wallet className="h-5 w-5 text-brand-700" aria-hidden />
          <div className="min-w-0">
            <h2 className="section-title">Mốc két tiền mặt</h2>
            <p className="mt-0.5 text-sm leading-snug text-slate-500">
              Ngày đếm/thanh lý két thực tế. Két chỉ tính phiếu từ ngày này.
            </p>
          </div>
        </div>

        <p
          className={
            savedTillMark
              ? "rounded-2xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800 ring-1 ring-emerald-100"
              : "rounded-2xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 ring-1 ring-amber-100"
          }
        >
          {savedTillMark
            ? `Đang dùng: đầu ngày ${savedTillMark.date
                .split("-")
                .reverse()
                .join("/")} két = ${formatCurrency(savedTillMark.amount)}`
            : "Chưa đặt mốc — két đang cộng từ phiếu đầu tiên"}
        </p>

        <form onSubmit={handleSaveTillMark} className="space-y-3">
          <label className="block">
            <FieldLabel>Ngày mốc (đầu ngày)</FieldLabel>
            <input
              type="date"
              className="field-input"
              value={tillMark.date}
              disabled={loading || !isSuperAdmin}
              onChange={(e) =>
                setTillMark((t) => ({ ...t, date: e.target.value }))
              }
              required
            />
          </label>
          <label className="block">
            <FieldLabel>Tiền mặt trong két lúc đó</FieldLabel>
            <input
              type="number"
              inputMode="numeric"
              min="0"
              step="1000"
              className="field-input money"
              value={tillMark.amount}
              disabled={loading || !isSuperAdmin}
              onChange={(e) =>
                setTillMark((t) => ({ ...t, amount: e.target.value }))
              }
              placeholder="0"
              required
            />
          </label>
          {isSuperAdmin ? (
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={savingTill || loading}
                className="btn-primary h-14 flex-1 disabled:opacity-50"
              >
                {savingTill ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Save className="h-5 w-5" aria-hidden />
                )}
                {savingTill ? "Đang lưu..." : "Lưu mốc két"}
              </button>
              {savedTillMark ? (
                <button
                  type="button"
                  disabled={savingTill || loading}
                  onClick={handleClearTillMark}
                  className="touch-btn h-14 bg-white px-4 text-sm font-semibold text-rose-700 ring-1 ring-rose-200 disabled:opacity-50"
                >
                  Bỏ mốc
                </button>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-slate-500">Chỉ Super Admin đổi được mốc két.</p>
          )}
        </form>
      </section>

      <section className="card-panel mb-6 space-y-4">
        <div className="flex items-center gap-2">
          <Building2 className="h-5 w-5 text-brand-700" aria-hidden />
          <div className="min-w-0">
            <h2 className="section-title">Tài khoản QR chung</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Khách quét nhận tiền nhanh
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveBank} className="space-y-3">
          <label className="block">
            <FieldLabel>Ngân hàng</FieldLabel>
            <input
              className="field-input"
              value={bank.bankName}
              disabled={loading}
              onChange={(e) =>
                setBank((b) => ({ ...b, bankName: e.target.value }))
              }
              placeholder="Vietcombank"
            />
          </label>
          <label className="block">
            <FieldLabel>Mã BIN (VietQR)</FieldLabel>
            <input
              className="field-input"
              value={bank.bankBin}
              disabled={loading}
              onChange={(e) =>
                setBank((b) => ({ ...b, bankBin: e.target.value }))
              }
              placeholder="970436"
              required
            />
            <p className="mt-1.5 text-xs text-slate-400">
              VCB 970436 · MB 970422 · TCB 970407
            </p>
          </label>
          <label className="block">
            <FieldLabel>Số tài khoản</FieldLabel>
            <input
              className="field-input"
              inputMode="numeric"
              value={bank.accountNumber}
              disabled={loading}
              onChange={(e) =>
                setBank((b) => ({ ...b, accountNumber: e.target.value }))
              }
              placeholder="0987654321"
              required
            />
          </label>
          <label className="block">
            <FieldLabel>Tên chủ tài khoản</FieldLabel>
            <input
              className="field-input"
              value={bank.accountName}
              disabled={loading}
              onChange={(e) =>
                setBank((b) => ({ ...b, accountName: e.target.value }))
              }
              placeholder="QUAN TRA DA"
              required
            />
          </label>
          <button
            type="submit"
            disabled={savingBank || loading}
            className="btn-primary h-14 disabled:opacity-50"
          >
            {savingBank ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Save className="h-5 w-5" aria-hidden />
            )}
            {savingBank ? "Đang lưu..." : "Lưu tài khoản QR"}
          </button>
        </form>
      </section>

      <section className="card-panel space-y-4">
        <div className="flex items-center gap-2">
          <Percent className="h-5 w-5 text-brand-700" aria-hidden />
          <div className="min-w-0">
            <h2 className="section-title">Tỷ lệ trích lập</h2>
            <p className="mt-0.5 text-sm leading-snug text-slate-500">
              Trích {percent || 0}% lợi nhuận gộp vào Quỹ đối ngoại trước chia
              cổ tức
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveFund} className="space-y-3">
          <label className="block">
            <FieldLabel>% Quỹ đối ngoại / tháng</FieldLabel>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              max="100"
              step="0.1"
              className="field-input money"
              value={percent}
              disabled={loading}
              onChange={(e) => setPercent(e.target.value)}
              placeholder="5"
              required
            />
          </label>

          <button
            type="submit"
            disabled={savingFund || loading}
            className="btn-primary h-14 disabled:opacity-50"
          >
            {savingFund ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Save className="h-5 w-5" aria-hidden />
            )}
            {savingFund ? "Đang lưu..." : "Lưu cấu hình quỹ"}
          </button>
        </form>
      </section>

      <SharedQrSheet open={previewQr} onClose={() => setPreviewQr(false)} />
    </AppShell>
  );
}

export default function DashboardSettingsPage() {
  return (
    <ProtectedRoute allowRoles={["investor", "superadmin"]}>
      <FundSettingsContent />
    </ProtectedRoute>
  );
}
