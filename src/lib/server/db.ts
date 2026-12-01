import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * 服务端数据库客户端（账号 / 验证码）。
 * 优先用 SUPABASE_SERVICE_ROLE_KEY（可绕过 RLS）；
 * 没有时退回 anon key —— 需要在 Supabase 里给 crow_* 表放开 RLS 策略（见 supabase/accounts.sql）。
 * 自定义 fetch 带超时：域名不存在或连不上时不能一直挂到平台默认的十几秒。
 */
let cached: { url: string; key: string; client: SupabaseClient } | null = null;

export function accountStoreTimeoutMs() {
  const raw = Number(process.env.CROW_ACCOUNT_STORE_TIMEOUT_MS);
  if (!Number.isFinite(raw)) return 3000;
  return Math.min(10_000, Math.max(200, Math.floor(raw)));
}

export function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), accountStoreTimeoutMs());
  const signal = init?.signal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([init.signal, ctrl.signal])
    : ctrl.signal;
  return fetch(input, { ...init, signal }).finally(() => clearTimeout(timer));
}

export function serverDb(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim() ?? "";
  if (!url || !key) return null;
  if (!cached || cached.url !== url || cached.key !== key) {
    cached = {
      url,
      key,
      client: createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: fetchWithTimeout },
      }),
    };
  }
  return cached.client;
}

export function resetServerDbCache() {
  cached = null;
}

export const ACCOUNT_TABLE = "crow_accounts";
export const CODE_TABLE = "crow_codes";
