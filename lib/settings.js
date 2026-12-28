import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import { db } from "./firebase";
import { subscribeDocument } from "./liveCollection";
import { DEFAULT_BANK, normalizeBank } from "./bank";
import { normalizeTillBaseline } from "./shopFundCloseMath";

export const GLOBAL_SETTINGS_ID = "global";
export const DEFAULT_RELATION_FUND_PERCENT = 5;

/** Cache RAM — QR / POS dùng ngay, không chờ snapshot đầu. */
let cachedGlobalSettings = null;

export function getCachedGlobalSettings() {
  return cachedGlobalSettings;
}

export function getCachedBank() {
  return cachedGlobalSettings?.bank || DEFAULT_BANK;
}

export function getSettingsRef() {
  return doc(db, "settings", GLOBAL_SETTINGS_ID);
}

function parseSettings(data = {}) {
  return {
    tillBaseline: normalizeTillBaseline({
      date: data.tillBaselineDate,
      amount: data.tillBaselineAmount,
    }),
    relationFundPercent:
      Number(data.relationFundPercent) >= 0
        ? Number(data.relationFundPercent)
        : DEFAULT_RELATION_FUND_PERCENT,
    bank: normalizeBank({
      bankBin: data.bankBin,
      accountNumber: data.accountNumber,
      accountName: data.accountName,
      bankName: data.bankName,
    }),
  };
}

function rememberSettings(settings) {
  cachedGlobalSettings = settings;
  return settings;
}

export async function fetchGlobalSettings() {
  const snap = await getDoc(getSettingsRef());
  if (!snap.exists()) {
    return rememberSettings(
      parseSettings({
        relationFundPercent: DEFAULT_RELATION_FUND_PERCENT,
        ...DEFAULT_BANK,
      })
    );
  }
  return rememberSettings(parseSettings(snap.data()));
}

export async function saveRelationFundPercent(percent) {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  await setDoc(
    getSettingsRef(),
    {
      relationFundPercent: value,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  if (cachedGlobalSettings) {
    cachedGlobalSettings = {
      ...cachedGlobalSettings,
      relationFundPercent: value,
    };
  }
  return value;
}

export async function saveBankAccount(bankInput) {
  const bank = normalizeBank(bankInput);
  await setDoc(
    getSettingsRef(),
    {
      bankBin: bank.bankBin,
      accountNumber: bank.accountNumber,
      accountName: bank.accountName,
      bankName: bank.bankName,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  if (cachedGlobalSettings) {
    cachedGlobalSettings = { ...cachedGlobalSettings, bank };
  } else {
    rememberSettings({
      relationFundPercent: DEFAULT_RELATION_FUND_PERCENT,
      bank,
    });
  }
  return bank;
}

/**
 * Mốc két tiền mặt: đầu ngày `date` két thật = `amount` (VD thanh lý về 0).
 * Két chỉ cộng phiếu từ mốc trở đi. null = bỏ mốc, tính từ phiếu đầu tiên.
 */
export async function saveTillBaseline(input) {
  const baseline = input ? normalizeTillBaseline(input) : null;
  if (input && !baseline) throw new Error("Chọn ngày mốc két");
  await setDoc(
    getSettingsRef(),
    {
      tillBaselineDate: baseline?.date || null,
      tillBaselineAmount: baseline ? baseline.amount : null,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  if (cachedGlobalSettings) {
    cachedGlobalSettings = { ...cachedGlobalSettings, tillBaseline: baseline };
  }
  return baseline;
}

export function subscribeGlobalSettings(callback, onError) {
  if (cachedGlobalSettings) {
    try {
      callback(cachedGlobalSettings);
    } catch {
      // ignore
    }
  }
  return subscribeDocument(
    getSettingsRef(),
    (snap) => {
      if (!snap.exists()) {
        callback(
          rememberSettings(
            parseSettings({
              relationFundPercent: DEFAULT_RELATION_FUND_PERCENT,
              ...DEFAULT_BANK,
            })
          )
        );
        return;
      }
      callback(rememberSettings(parseSettings(snap.data())));
    },
    onError
  );
}
