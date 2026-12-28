'use client';

import { Money } from "@/components/StatusBadges";
import { cn } from "@/lib/utils";

function Row({ label, amount, sign, tone, sub = false, strong = false }) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-3",
        sub ? "pl-4 text-xs text-slate-500" : "text-sm",
        strong && "border-t border-slate-200 pt-2"
      )}
    >
      <span className={strong ? "font-bold text-slate-900" : sub ? "" : "text-slate-600"}>
        {label}
      </span>
      <span
        className={cn(
          "money shrink-0 whitespace-nowrap font-bold",
          sub && "font-semibold",
          tone === "in" && "text-emerald-700",
          tone === "out" && "text-rose-700",
          !tone && "text-slate-900"
        )}
      >
        {sign}
        <Money amount={Math.abs(Number(amount) || 0)} />
      </span>
    </div>
  );
}

/**
 * Két = thu bán tiền mặt + vốn CĐT chuyển vào (+ nạp khác) − chi ra từ két
 * (nhập hàng + chi tiêu). totals: { cashSales, fundIn, capitalIn, expense,
 * inventory, balance }.
 */
export default function TillBreakdown({
  totals,
  scopeLabel = "",
  bankingSales = null,
  bankingSalesLabel = "",
  balanceLabel = "Két còn lại",
  openingLabel = "Két tại mốc",
  className,
}) {
  const cashSales = Number(totals?.cashSales) || 0;
  const fundIn = Number(totals?.fundIn) || 0;
  const capitalIn = Number(totals?.capitalIn) || 0;
  const otherIn = fundIn - capitalIn;
  const expense = Number(totals?.expense) || 0;
  const inventory = Number(totals?.inventory) || 0;
  const spending = expense - inventory;
  const balance = Number(totals?.balance) || 0;
  const opening = Number(totals?.opening) || 0;
  const scope = scopeLabel ? ` · ${scopeLabel}` : "";

  return (
    <div className={cn("card-panel space-y-1.5 !px-4 !py-3", className)}>
      {opening !== 0 ? (
        <Row
          label={openingLabel}
          amount={opening}
          sign={opening < 0 ? "− " : ""}
        />
      ) : null}
      <Row label={`Thu bán tiền mặt${scope}`} amount={cashSales} sign="+ " tone="in" />
      <Row
        label={`Vốn chủ đầu tư chuyển vào${scope}`}
        amount={capitalIn}
        sign="+ "
        tone="in"
      />
      {otherIn !== 0 ? (
        <Row label="Nạp quỹ khác" amount={otherIn} sign="+ " tone="in" />
      ) : null}
      <Row label={`Chi ra từ két${scope}`} amount={expense} sign="− " tone="out" />
      <Row label="Nhập hàng" amount={inventory} sign="− " sub />
      <Row label="Chi tiêu (lương, điện nước, thuê nhà…)" amount={spending} sign="− " sub />
      <Row
        label={balanceLabel}
        amount={balance}
        sign={balance < 0 ? "− " : ""}
        tone={balance < 0 ? "out" : "in"}
        strong
      />
      {bankingSales != null ? (
        <p className="pt-1 text-xs leading-snug text-slate-500">
          Bán chuyển khoản
          {bankingSalesLabel ? ` ${bankingSalesLabel}` : ""}:{" "}
          <span className="font-semibold text-sky-700">
            <Money amount={bankingSales} />
          </span>{" "}
          — không vào két, vào sổ vốn.
        </p>
      ) : null}
    </div>
  );
}
