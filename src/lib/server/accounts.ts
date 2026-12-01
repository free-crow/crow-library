import crypto from "node:crypto";
import { openAccountStore, StoreUnavailableError, type StoredAccount, type StoredCode } from "./accountStore";

/**
 * 账号与验证码。
 * 只在 durable store 写入成功后才返回账号。EdgeOne Blob、能连通的 Supabase，
 * 或开发环境 / CROW_DATA_DIR 的文件目录。生产环境不使用项目 .data 和进程内存。
 * 没有可用存储时抛出 StoreUnavailableError，由接口返回 503，而不是「账号不存在」。
 */

export type Account = StoredAccount;
export { StoreUnavailableError };

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
}

function hashPassword(password: string, salt: string) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

async function requireStore() {
  const store = await openAccountStore();
  if (!store) throw new StoreUnavailableError();
  return store;
}

export async function findAccount(email: string): Promise<Account | null> {
  const store = await requireStore();
  return store.getAccount(normalizeEmail(email));
}

export async function createAccount(email: string, password: string, nick?: string): Promise<Account> {
  const store = await requireStore();
  const key = normalizeEmail(email);
  if (await store.getAccount(key)) throw new Error("EMAIL_TAKEN");
  const salt = crypto.randomBytes(16).toString("hex");
  const account: Account = {
    email: key,
    nick: nick?.trim() || key.split("@")[0] || "乌鸦读者",
    salt,
    hash: hashPassword(password, salt),
    createdAt: Date.now(),
  };
  const inserted = await store.insertAccount(account);
  if (inserted === "taken") throw new Error("EMAIL_TAKEN");
  return account;
}

/** 重置密码。账号不在已打开的库里时返回 false；库写失败则抛出，不能假装已改掉。 */
export async function updatePassword(email: string, password: string): Promise<boolean> {
  const store = await requireStore();
  const key = normalizeEmail(email);
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = hashPassword(password, salt);
  return store.updateSecrets(key, salt, hash);
}

export async function verifyPassword(email: string, password: string): Promise<Account | null> {
  const account = await findAccount(email);
  if (!account) return null;
  const hash = hashPassword(password, account.salt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(account.hash, "hex");
  if (a.length !== b.length) return null;
  return crypto.timingSafeEqual(a, b) ? account : null;
}

export async function issueCode(email: string): Promise<{ code: string; retryAfter?: number }> {
  const store = await requireStore();
  const key = normalizeEmail(email);
  const now = Date.now();
  const prev = await store.getCode(key);
  if (prev && now - prev.lastSentAt < 60_000) {
    return { code: "", retryAfter: Math.ceil((60_000 - (now - prev.lastSentAt)) / 1000) };
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const rec: StoredCode = { code, expiresAt: now + 10 * 60_000, lastSentAt: now };
  await store.putCode(key, rec);
  return { code };
}

export async function consumeCode(email: string, code: string): Promise<boolean> {
  const store = await requireStore();
  const key = normalizeEmail(email);
  const rec = await store.getCode(key);
  if (!rec || rec.expiresAt < Date.now() || rec.code !== code.trim()) return false;
  await store.deleteCode(key);
  return true;
}
