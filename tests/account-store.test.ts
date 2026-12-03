import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";
import {
  accountFunctionOriginFromRequest,
  accountStoreKind,
  defaultFileDir,
  defaultOpenBlob,
  resetAccountStoreForTests,
  setAccountStoreDepsForTests,
  StoreUnavailableError,
  type DurableStore,
  type StoredAccount,
  type StoredCode,
} from "../src/lib/server/accountStore";
import { MAC_HEADER, TS_HEADER, handleAccountBlobRequest, signAccountBlob } from "../cloud-functions/lib/account-blob-protocol.js";
import { createAccount, issueCode, verifyPassword } from "../src/lib/server/accounts";
import { POST as login } from "../src/app/api/auth/login/route";
import { POST as register } from "../src/app/api/auth/register/route";
import { POST as sendCode } from "../src/app/api/auth/send-code/route";
import { GET as status } from "../src/app/api/status/route";

const ENV_KEYS = [
  "NODE_ENV",
  "CROW_DATA_DIR",
  "CROW_ACCOUNT_STORE_TIMEOUT_MS",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "PAGES_BLOB_DEPLOY_CREDENTIAL",
  "PAGES_PROJECT_ID",
  "CROW_BLOB_FUNCTION",
  "CROW_ACCOUNT_FUNCTION_ORIGIN",
  "CROW_ACCOUNT_STORE_KEY",
  "SMTP_PASS",
] as const;

function snapshotEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]])) as Record<string, string | undefined>;
}

function envBag() {
  return process.env as Record<string, string | undefined>;
}

function restoreEnv(saved: Record<string, string | undefined>) {
  const env = envBag();
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete env[key];
    else env[key] = saved[key];
  }
}

function memoryStore(kind: DurableStore["kind"]): DurableStore & { accounts: Map<string, StoredAccount> } {
  const accounts = new Map<string, StoredAccount>();
  const codes = new Map<string, StoredCode>();
  return {
    kind,
    accounts,
    async getAccount(email) { return accounts.get(email) ?? null; },
    async insertAccount(account) {
      if (accounts.has(account.email)) return "taken";
      accounts.set(account.email, account);
      return "ok";
    },
    async updateSecrets(email, salt, hash) {
      const current = accounts.get(email);
      if (!current) return false;
      accounts.set(email, { ...current, salt, hash });
      return true;
    },
    async getCode(email) { return codes.get(email) ?? null; },
    async putCode(email, rec) { codes.set(email, rec); },
    async deleteCode(email) { codes.delete(email); },
  };
}

function request(body: unknown) {
  return { json: async () => body } as NextRequest;
}

describe("account store", { concurrency: 1 }, () => {
  let saved: Record<string, string | undefined>;
  let dirs: string[];

  beforeEach(() => {
    saved = snapshotEnv();
    dirs = [];
    resetAccountStoreForTests();
    envBag().NODE_ENV = "production";
    delete process.env.CROW_DATA_DIR;
    delete process.env.CROW_ACCOUNT_STORE_TIMEOUT_MS;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.PAGES_BLOB_DEPLOY_CREDENTIAL;
    delete process.env.PAGES_PROJECT_ID;
    delete process.env.CROW_ACCOUNT_FUNCTION_ORIGIN;
    delete process.env.CROW_ACCOUNT_STORE_KEY;
    delete process.env.SMTP_PASS;
    process.env.CROW_BLOB_FUNCTION = "off";
    resetAccountStoreForTests();
  });

  afterEach(async () => {
    restoreEnv(saved);
    resetAccountStoreForTests();
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempDir() {
    const dir = await mkdtemp(path.join(tmpdir(), "crow-accounts-"));
    dirs.push(dir);
    return dir;
  }

  function useFile(dir: string) {
    setAccountStoreDepsForTests({
      openBlob: async () => null,
      openSupabase: async () => null,
      fileDir: () => dir,
    });
  }

  test("default file directory is development-only unless CROW_DATA_DIR is set", () => {
    envBag().NODE_ENV = "development";
    delete process.env.CROW_DATA_DIR;
    assert.equal(defaultFileDir(), path.join(process.cwd(), ".data"));
    envBag().NODE_ENV = "production";
    assert.equal(defaultFileDir(), null);
    process.env.CROW_DATA_DIR = "/var/lib/crow";
    assert.equal(defaultFileDir(), "/var/lib/crow");
  });

  test("blob without injected credentials logs MISSING_ENVIRONMENT and does not hang", async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
    const started = Date.now();
    try {
      assert.equal(await defaultOpenBlob(), null);
      assert.ok(Date.now() - started < 1000);
    } finally {
      console.warn = original;
    }
    const text = warnings.join("\n");
    assert.match(text, /MISSING_ENVIRONMENT/);
    assert.match(text, /deployCredential/);
  });

  test("only the production site host is accepted for the blob function", () => {
    assert.equal(
      accountFunctionOriginFromRequest({ headers: new Headers({ host: "crowlibrary.top" }) }),
      "https://crowlibrary.top",
    );
    assert.equal(
      accountFunctionOriginFromRequest({ headers: new Headers({ "x-forwarded-host": "www.crowlibrary.top", "x-forwarded-proto": "https" }) }),
      "https://www.crowlibrary.top",
    );
    assert.equal(
      accountFunctionOriginFromRequest({ headers: new Headers({ host: "evil.example", "x-forwarded-proto": "https" }) }),
      null,
    );
    assert.equal(accountFunctionOriginFromRequest(undefined), null);
  });

  test("native cloud function statically imports getStore and exports onRequest", async () => {
    const source = await readFile(new URL("../cloud-functions/api/crow-account-store.js", import.meta.url), "utf8");
    assert.match(source, /import\s*\{[^}]*\bgetStore\b[^}]*\}\s*from\s*["']@edgeone\/pages-blob["']/);
    assert.match(source, /export\s+async\s+function\s+onRequest/);
    assert.match(source, /export\s+default\s+onRequest/);
    assert.equal(source.includes("await import("), false);
    assert.equal(source.includes("PAGES_BLOB_DEPLOY_CREDENTIAL"), false);
    const mod = await import("../cloud-functions/api/crow-account-store.js");
    assert.equal(typeof mod.onRequest, "function");
    assert.equal(mod.default, mod.onRequest);

    const body = JSON.stringify({ op: "probe" });
    const ts = String(Date.now());
    const response = await mod.onRequest({
      request: new Request("http://127.0.0.1/api/crow-account-store", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [TS_HEADER]: ts,
          [MAC_HEADER]: signAccountBlob("test-store-key", ts, body),
        },
        body,
      }),
      env: { CROW_ACCOUNT_STORE_KEY: "test-store-key" },
    });
    assert.equal(response.status, 503);
    const payload = await response.json() as { code?: string; message?: string };
    assert.equal(payload.code, "MISSING_ENVIRONMENT");
    assert.match(payload.message || "", /deployCredential/);
  });

  test("unauthenticated blob function calls do not return account secrets", async () => {
    const response = await handleAccountBlobRequest(new Request("http://127.0.0.1/api/crow-account-store", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "get", key: "accounts/reader%40example.com" }),
    }), {
      env: { CROW_ACCOUNT_STORE_KEY: "test-store-key" },
      async get() { return { hash: "stored-password-hash", salt: "stored-salt" }; },
      async set() { throw new Error("should not write"); },
      async delete() { throw new Error("should not delete"); },
    });
    assert.equal(response.status, 401);
    const text = await response.text();
    assert.equal(text.includes("stored-password-hash"), false);
    assert.equal(text.includes("stored-salt"), false);
  });

  test("production without a durable store returns 503 instead of a missing account", async () => {
    const loginRes = await login(request({ email: "reader@example.com", password: "secret12" }));
    assert.equal(loginRes.status, 503);
    const loginBody = await loginRes.json();
    assert.equal(loginBody.error, "账号服务暂不可用");
    assert.equal(loginBody.code, "STORE_UNAVAILABLE");
    assert.equal(JSON.stringify(loginBody).includes("账号不存在"), false);

    const codeRes = await sendCode(request({ email: "reader@example.com", purpose: "register" }));
    assert.equal(codeRes.status, 503);
    assert.equal((await codeRes.json()).code, "STORE_UNAVAILABLE");

    const statusRes = await status(request({}));
    assert.equal((await statusRes.json()).accountStore, "unavailable");
    await assert.rejects(() => createAccount("reader@example.com", "secret12"), StoreUnavailableError);
    await assert.rejects(() => readFile(path.join(process.cwd(), ".data", "accounts.json"), "utf8"), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
  });

  test("an unreachable Supabase project is not reported as the open store", async () => {
    const server = http.createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${address.port}`;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
    process.env.CROW_ACCOUNT_STORE_TIMEOUT_MS = "400";
    setAccountStoreDepsForTests({ openBlob: async () => null });
    const started = Date.now();
    try {
      assert.equal(await accountStoreKind(), "unavailable");
      assert.ok(Date.now() - started < 2000);
      const body = await (await status(request({}))).json();
      assert.equal(body.supabase, "on");
      assert.equal(body.accountStore, "unavailable");
      const loginRes = await login(request({ email: "reader@example.com", password: "secret12" }));
      assert.equal(loginRes.status, 503);
      assert.equal((await loginRes.json()).error, "账号服务暂不可用");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  test("file store keeps an account after the process cache is cleared", async () => {
    const dir = await tempDir();
    useFile(dir);
    const email = "reader@example.com";
    const issued = await issueCode(email);
    const reg = await register(request({ email, code: issued.code, password: "secret12", nick: "读者" }));
    assert.equal(reg.status, 200);
    assert.equal((await reg.json()).user.email, email);

    const again = await register(request({ email, code: "000000", password: "secret12" }));
    assert.equal(again.status, 409);

    assert.equal((await login(request({ email, password: "secret12" }))).status, 200);
    assert.equal((await login(request({ email, password: "wrong-password" }))).status, 401);
    const missing = await login(request({ email: "other@example.com", password: "secret12" }));
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).error, "账号不存在或密码错误");

    const raw = await readFile(path.join(dir, "accounts.json"), "utf8");
    assert.equal(raw.includes("secret12"), false);
    assert.equal(JSON.parse(raw)[email].nick, "读者");

    resetAccountStoreForTests();
    useFile(dir);
    const relogin = await login(request({ email, password: "secret12" }));
    assert.equal(relogin.status, 200);
    assert.equal((await relogin.json()).user.nick, "读者");
    assert.equal((await status(request({}))).status, 200);
    assert.equal((await (await status(request({}))).json()).accountStore, "file");
  });

  test("production uses CROW_DATA_DIR and prefers blob over supabase over file", async () => {
    const dir = await tempDir();
    let fileLooks = 0;
    const blob = memoryStore("edgeone-blob");
    const supabase = memoryStore("supabase");
    setAccountStoreDepsForTests({
      openBlob: async () => blob,
      openSupabase: async () => supabase,
      fileDir: () => { fileLooks += 1; return dir; },
    });
    const account = await createAccount("blob@example.com", "secret12");
    assert.equal(account.email, "blob@example.com");
    assert.equal(blob.accounts.has("blob@example.com"), true);
    assert.equal(supabase.accounts.size, 0);
    assert.equal(fileLooks, 0);
    assert.equal(await accountStoreKind(), "edgeone-blob");
    assert.ok(await verifyPassword("blob@example.com", "secret12"));

    resetAccountStoreForTests();
    setAccountStoreDepsForTests({
      openBlob: async () => null,
      openSupabase: async () => supabase,
      fileDir: () => dir,
    });
    await createAccount("supa@example.com", "secret12");
    assert.equal(supabase.accounts.has("supa@example.com"), true);
    assert.equal(await accountStoreKind(), "supabase");

    resetAccountStoreForTests();
    process.env.CROW_DATA_DIR = dir;
    setAccountStoreDepsForTests({
      openBlob: async () => null,
      openSupabase: async () => null,
    });
    assert.equal(await accountStoreKind(), "file");
    await createAccount("file@example.com", "secret12");
    const saved = JSON.parse(await readFile(path.join(dir, "accounts.json"), "utf8"));
    assert.equal(saved["file@example.com"].email, "file@example.com");
  });

  test("register then a fresh login still finds the account stored by the blob function", async () => {
    const records = new Map<string, unknown>();
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const headers = new Headers();
      const mac = req.headers["x-crow-account-mac"];
      const ts = req.headers["x-crow-account-ts"];
      if (typeof mac === "string") headers.set("x-crow-account-mac", mac);
      if (typeof ts === "string") headers.set("x-crow-account-ts", ts);
      const response = await handleAccountBlobRequest(new Request("http://127.0.0.1/api/crow-account-store", {
        method: req.method,
        headers,
        body: Buffer.concat(chunks),
      }), {
        env: { CROW_ACCOUNT_STORE_KEY: "test-store-key" },
        async get(key) { return records.has(key) ? records.get(key) : null; },
        async set(key, value) { records.set(key, value); },
        async delete(key) { records.delete(key); },
      });
      const payload = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(payload);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    delete process.env.CROW_BLOB_FUNCTION;
    process.env.CROW_ACCOUNT_FUNCTION_ORIGIN = `http://127.0.0.1:${address.port}`;
    process.env.CROW_ACCOUNT_STORE_KEY = "test-store-key";
    resetAccountStoreForTests();
    const email = "blob-reader@example.com";
    try {
      const codeRes = await sendCode(request({ email, purpose: "register" }));
      assert.equal(codeRes.status, 200);
      const demoCode = (await codeRes.json()).demoCode;
      assert.equal(typeof demoCode, "string");

      const reg = await register(request({ email, code: demoCode, password: "secret12", nick: "读者" }));
      assert.equal(reg.status, 200);
      assert.equal((await reg.json()).user.nick, "读者");
      assert.equal(JSON.stringify([...records.values()]).includes("secret12"), false);

      resetAccountStoreForTests();
      process.env.CROW_ACCOUNT_FUNCTION_ORIGIN = `http://127.0.0.1:${address.port}`;
      process.env.CROW_ACCOUNT_STORE_KEY = "test-store-key";
      delete process.env.CROW_BLOB_FUNCTION;

      const relogin = await login(request({ email, password: "secret12" }));
      assert.equal(relogin.status, 200);
      assert.equal((await relogin.json()).user.nick, "读者");
      assert.equal((await login(request({ email, password: "wrong-password" }))).status, 401);
      const body = await (await status(request({}))).json();
      assert.equal(body.accountStore, "edgeone-blob");
      await assert.rejects(
        () => readFile(path.join(process.cwd(), ".data", "accounts.json"), "utf8"),
        (error: NodeJS.ErrnoException) => error.code === "ENOENT",
      );
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  test("a failed write on the chosen store does not fall through to a file", async () => {
    const dir = await tempDir();
    let fileLooks = 0;
    setAccountStoreDepsForTests({
      openBlob: async () => null,
      openSupabase: async () => ({
        ...memoryStore("supabase"),
        async insertAccount() { throw new StoreUnavailableError(); },
      }),
      fileDir: () => { fileLooks += 1; return dir; },
    });
    await assert.rejects(() => createAccount("reader@example.com", "secret12"), StoreUnavailableError);
    assert.equal(fileLooks, 0);
    const loginRes = await login(request({ email: "reader@example.com", password: "secret12" }));
    assert.equal(loginRes.status, 401);
    assert.equal((await loginRes.json()).error, "账号不存在或密码错误");

    resetAccountStoreForTests();
    setAccountStoreDepsForTests({
      openBlob: async () => null,
      openSupabase: async () => ({
        ...memoryStore("supabase"),
        async getAccount() { throw new StoreUnavailableError(); },
      }),
      fileDir: () => dir,
    });
    const down = await login(request({ email: "reader@example.com", password: "secret12" }));
    assert.equal(down.status, 503);
    assert.equal((await down.json()).code, "STORE_UNAVAILABLE");
  });
});
