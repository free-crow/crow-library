import crypto from "node:crypto";

/**
 * Next.js 路由与原生 Cloud Function 之间的账号 Blob 协议。
 * 平台只在 cloud-functions 的 onRequest 里注入 Blob 凭证，所以真正的 getStore
 * 发生在 cloud-functions/api/crow-account-store.js。这里只定义调用格式和鉴权，
 * 不读取、不保存任何令牌。
 */

export const ACCOUNT_BLOB_PATH = "/api/crow-account-store";
export const MAC_HEADER = "x-crow-account-mac";
export const TS_HEADER = "x-crow-account-ts";

const SKEW_MS = 120_000;
const KEY_RE = /^(?:accounts|codes)\/[A-Za-z0-9._~%-]{1,512}$/;

export function accountStoreKey(env) {
  const source = env || {};
  const explicit = typeof source.CROW_ACCOUNT_STORE_KEY === "string" ? source.CROW_ACCOUNT_STORE_KEY.trim() : "";
  if (explicit) return explicit;
  const smtp = typeof source.SMTP_PASS === "string" ? source.SMTP_PASS.trim() : "";
  return smtp;
}

export function signAccountBlob(key, ts, body) {
  return crypto.createHmac("sha256", key).update(`${ts}.POST.${ACCOUNT_BLOB_PATH}.${body}`).digest("hex");
}

export function verifyAccountBlob(key, ts, body, mac) {
  if (!key || !ts || !mac) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > SKEW_MS) return false;
  const expected = signAccountBlob(key, ts, body);
  const a = Buffer.from(expected);
  const b = Buffer.from(String(mac));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAccountKey(key) {
  return typeof key === "string" && KEY_RE.test(key);
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function blobFailure(error) {
  const code = error && typeof error === "object" && typeof error.code === "string" ? error.code : "";
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`Crow Library EdgeOne Blob open failed: ${[code, message].filter(Boolean).join(" ")}`);
  return json(503, { ok: false, error: "blob", code, message });
}

/**
 * @param {Request} request
 * @param {{ env: Record<string, string | undefined>, get: (key: string) => Promise<unknown>, set: (key: string, value: unknown) => Promise<void>, delete: (key: string) => Promise<void> }} deps
 */
export async function handleAccountBlobRequest(request, deps) {
  if (!request || request.method !== "POST") return json(405, { ok: false, error: "method" });
  const body = await request.text();
  const key = accountStoreKey(deps.env);
  const ts = request.headers.get(TS_HEADER);
  const mac = request.headers.get(MAC_HEADER);
  if (!key || !verifyAccountBlob(key, ts, body, mac)) {
    console.warn("Crow Library EdgeOne Blob function unauthorized: SMTP_PASS / CROW_ACCOUNT_STORE_KEY missing or mismatched.");
    return json(401, { ok: false, error: "unauthorized" });
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return json(400, { ok: false, error: "bad-json" });
  }
  if (!payload || typeof payload !== "object") return json(400, { ok: false, error: "bad-json" });
  try {
    if (payload.op === "probe") {
      await deps.get("_probe");
      return json(200, { ok: true, value: null });
    }
    if (payload.op === "get") {
      if (!isAccountKey(payload.key)) return json(400, { ok: false, error: "bad-key" });
      const value = await deps.get(payload.key);
      return json(200, { ok: true, value: value ?? null });
    }
    if (payload.op === "set") {
      if (!isAccountKey(payload.key)) return json(400, { ok: false, error: "bad-key" });
      await deps.set(payload.key, payload.value);
      return json(200, { ok: true });
    }
    if (payload.op === "delete") {
      if (!isAccountKey(payload.key)) return json(400, { ok: false, error: "bad-key" });
      await deps.delete(payload.key);
      return json(200, { ok: true });
    }
    return json(400, { ok: false, error: "bad-op" });
  } catch (error) {
    return blobFailure(error);
  }
}
