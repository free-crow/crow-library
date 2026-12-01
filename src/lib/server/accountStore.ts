import { promises as fs } from "node:fs";
import path from "node:path";
import type { PagesBlobStore } from "@edgeone/pages-blob";
import { ACCOUNT_TABLE, CODE_TABLE, accountStoreTimeoutMs, resetServerDbCache, serverDb } from "./db";

/**
 * 账号只在「真正打开」的持久化存储里算创建成功。
 * 顺序：EdgeOne Blob（平台注入凭证）→ 能连通的 Supabase → 开发环境或 CROW_DATA_DIR 指向的目录。
 * 生产环境不会把项目里的 .data 或进程内存当成成功。都不可用时调用方返回 503。
 */

export type AccountStoreKind = "edgeone-blob" | "supabase" | "file" | "unavailable";
export type OpenedStoreKind = Exclude<AccountStoreKind, "unavailable">;

export interface StoredAccount {
  email: string;
  nick: string;
  salt: string;
  hash: string;
  createdAt: number;
}

export interface StoredCode {
  code: string;
  expiresAt: number;
  lastSentAt: number;
}

export interface DurableStore {
  kind: OpenedStoreKind;
  getAccount(email: string): Promise<StoredAccount | null>;
  insertAccount(account: StoredAccount): Promise<"ok" | "taken">;
  updateSecrets(email: string, salt: string, hash: string): Promise<boolean>;
  getCode(email: string): Promise<StoredCode | null>;
  putCode(email: string, rec: StoredCode): Promise<void>;
  deleteCode(email: string): Promise<void>;
}

export class StoreUnavailableError extends Error {
  readonly code = "STORE_UNAVAILABLE";
  constructor() {
    super("STORE_UNAVAILABLE");
    this.name = "StoreUnavailableError";
  }
}

const BLOB_NAME = "crow-accounts";
const FAILURE_TTL_MS = 15_000;

type Opener = () => Promise<DurableStore | null>;

const deps: { openBlob: Opener; openSupabase: Opener; fileDir: () => string | null } = {
  openBlob: defaultOpenBlob,
  openSupabase: defaultOpenSupabase,
  fileDir: defaultFileDir,
};

let cached: { store: DurableStore | null; at: number } | undefined;
let inflight: Promise<DurableStore | null> | null = null;
let warned = false;

export function defaultFileDir(): string | null {
  const explicit = process.env.CROW_DATA_DIR?.trim();
  if (explicit) return explicit;
  if (process.env.NODE_ENV === "production") return null;
  return path.join(process.cwd(), ".data");
}

export function resetAccountStoreForTests() {
  cached = undefined;
  inflight = null;
  warned = false;
  deps.openBlob = defaultOpenBlob;
  deps.openSupabase = defaultOpenSupabase;
  deps.fileDir = defaultFileDir;
  resetServerDbCache();
}

export function setAccountStoreDepsForTests(partial: Partial<typeof deps>) {
  if (partial.openBlob) deps.openBlob = partial.openBlob;
  if (partial.openSupabase) deps.openSupabase = partial.openSupabase;
  if (partial.fileDir) deps.fileDir = partial.fileDir;
  cached = undefined;
  inflight = null;
}

function withTimeout<T>(work: PromiseLike<T>, ms = accountStoreTimeoutMs()): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("account store timeout")), ms);
    Promise.resolve(work).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function isAccount(value: unknown): value is StoredAccount {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.email === "string"
    && typeof row.nick === "string"
    && typeof row.salt === "string"
    && typeof row.hash === "string"
    && typeof row.createdAt === "number";
}

function isCode(value: unknown): value is StoredCode {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.code === "string" && typeof row.expiresAt === "number" && typeof row.lastSentAt === "number";
}

function accountKey(email: string) {
  return `accounts/${encodeURIComponent(email)}`;
}

function codeKey(email: string) {
  return `codes/${encodeURIComponent(email)}`;
}

function blobStore(blob: PagesBlobStore): DurableStore {
  const read = async <T>(key: string, guard: (value: unknown) => value is T): Promise<T | null> => {
    let value: unknown;
    try {
      value = await withTimeout(blob.get(key, { type: "json", consistency: "strong" }));
    } catch {
      throw new StoreUnavailableError();
    }
    if (value == null) return null;
    if (!guard(value)) throw new StoreUnavailableError();
    return value;
  };
  const write = async (key: string, value: unknown) => {
    try {
      await withTimeout(blob.setJSON(key, value));
    } catch {
      throw new StoreUnavailableError();
    }
  };
  return {
    kind: "edgeone-blob",
    getAccount: (email) => read(accountKey(email), isAccount),
    async insertAccount(account) {
      const existing = await read(accountKey(account.email), isAccount);
      if (existing) return "taken";
      await write(accountKey(account.email), account);
      return "ok";
    },
    async updateSecrets(email, salt, hash) {
      const existing = await read(accountKey(email), isAccount);
      if (!existing) return false;
      await write(accountKey(email), { ...existing, salt, hash });
      return true;
    },
    getCode: (email) => read(codeKey(email), isCode),
    async putCode(email, rec) {
      await write(codeKey(email), rec);
    },
    async deleteCode(email) {
      try {
        await withTimeout(blob.delete(codeKey(email)));
      } catch {
        throw new StoreUnavailableError();
      }
    },
  };
}

export async function defaultOpenBlob(): Promise<DurableStore | null> {
  let getStore: typeof import("@edgeone/pages-blob").getStore;
  try {
    ({ getStore } = await import("@edgeone/pages-blob"));
  } catch {
    return null;
  }
  let blob: PagesBlobStore;
  try {
    const token = process.env.PAGES_BLOB_DEPLOY_CREDENTIAL?.trim();
    const projectId = process.env.PAGES_PROJECT_ID?.trim();
    blob = token && projectId
      ? getStore({ name: BLOB_NAME, consistency: "strong", token, projectId })
      : getStore({ name: BLOB_NAME, consistency: "strong" });
  } catch {
    return null;
  }
  try {
    await withTimeout(blob.get("_probe", { type: "text", consistency: "strong" }));
  } catch {
    return null;
  }
  return blobStore(blob);
}

interface AccountRow {
  email: string;
  nick: string;
  salt: string;
  hash: string;
  created_at: string;
}

interface CodeRow {
  code: string;
  expires_at: string;
  last_sent_at: string;
}

function supabaseStore(client: NonNullable<ReturnType<typeof serverDb>>): DurableStore {
  return {
    kind: "supabase",
    async getAccount(email) {
      const { data, error } = await client.from(ACCOUNT_TABLE).select("email,nick,salt,hash,created_at").eq("email", email).maybeSingle();
      if (error) throw new StoreUnavailableError();
      if (!data) return null;
      const row = data as AccountRow;
      return {
        email: row.email,
        nick: row.nick,
        salt: row.salt,
        hash: row.hash,
        createdAt: new Date(row.created_at).getTime(),
      };
    },
    async insertAccount(account) {
      const { error } = await client.from(ACCOUNT_TABLE).insert({
        email: account.email, nick: account.nick, salt: account.salt, hash: account.hash,
      });
      if (!error) return "ok";
      if (error.code === "23505") return "taken";
      throw new StoreUnavailableError();
    },
    async updateSecrets(email, salt, hash) {
      const { data, error } = await client.from(ACCOUNT_TABLE).update({ salt, hash }).eq("email", email).select("email");
      if (error) throw new StoreUnavailableError();
      return Array.isArray(data) && data.length > 0;
    },
    async getCode(email) {
      const { data, error } = await client.from(CODE_TABLE).select("code,expires_at,last_sent_at").eq("email", email).maybeSingle();
      if (error) throw new StoreUnavailableError();
      if (!data) return null;
      const row = data as CodeRow;
      return { code: row.code, expiresAt: new Date(row.expires_at).getTime(), lastSentAt: new Date(row.last_sent_at).getTime() };
    },
    async putCode(email, rec) {
      const { error } = await client.from(CODE_TABLE).upsert({
        email,
        code: rec.code,
        expires_at: new Date(rec.expiresAt).toISOString(),
        last_sent_at: new Date(rec.lastSentAt).toISOString(),
      });
      if (error) throw new StoreUnavailableError();
    },
    async deleteCode(email) {
      const { error } = await client.from(CODE_TABLE).delete().eq("email", email);
      if (error) throw new StoreUnavailableError();
    },
  };
}

export async function defaultOpenSupabase(): Promise<DurableStore | null> {
  const client = serverDb();
  if (!client) return null;
  try {
    const { error } = await withTimeout(client.from(ACCOUNT_TABLE).select("email").limit(1));
    if (error) return null;
  } catch {
    return null;
  }
  return supabaseStore(client);
}

async function readJson<T>(file: string): Promise<Record<string, T>> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return {};
    throw new StoreUnavailableError();
  }
}

async function writeJson(file: string, value: unknown) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(tmp, file);
}

export async function openFileStore(dir: string): Promise<DurableStore | null> {
  try {
    await fs.mkdir(dir, { recursive: true });
    const probe = path.join(dir, ".writable");
    await fs.writeFile(probe, "ok", "utf8");
    await fs.rm(probe, { force: true });
  } catch {
    return null;
  }
  const accountsFile = path.join(dir, "accounts.json");
  const codesFile = path.join(dir, "codes.json");
  let chain: Promise<void> = Promise.resolve();
  const lock = <T>(fn: () => Promise<T>) => {
    const run = chain.then(fn, fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  };
  return {
    kind: "file",
    getAccount: (email) => lock(async () => {
      const all = await readJson<StoredAccount>(accountsFile);
      if (!(email in all)) return null;
      if (!isAccount(all[email])) throw new StoreUnavailableError();
      return all[email];
    }),
    insertAccount: (account) => lock(async () => {
      const all = await readJson<StoredAccount>(accountsFile);
      if (all[account.email]) return "taken";
      all[account.email] = account;
      try {
        await writeJson(accountsFile, all);
      } catch {
        throw new StoreUnavailableError();
      }
      return "ok";
    }),
    updateSecrets: (email, salt, hash) => lock(async () => {
      const all = await readJson<StoredAccount>(accountsFile);
      if (!(email in all)) return false;
      const existing = all[email];
      if (!isAccount(existing)) throw new StoreUnavailableError();
      all[email] = { ...existing, salt, hash };
      try {
        await writeJson(accountsFile, all);
      } catch {
        throw new StoreUnavailableError();
      }
      return true;
    }),
    getCode: (email) => lock(async () => {
      const all = await readJson<StoredCode>(codesFile);
      if (!(email in all)) return null;
      if (!isCode(all[email])) throw new StoreUnavailableError();
      return all[email];
    }),
    putCode: (email, rec) => lock(async () => {
      const all = await readJson<StoredCode>(codesFile);
      all[email] = rec;
      try {
        await writeJson(codesFile, all);
      } catch {
        throw new StoreUnavailableError();
      }
    }),
    deleteCode: (email) => lock(async () => {
      const all = await readJson<StoredCode>(codesFile);
      delete all[email];
      try {
        await writeJson(codesFile, all);
      } catch {
        throw new StoreUnavailableError();
      }
    }),
  };
}

async function selectStore(): Promise<DurableStore | null> {
  try {
    const blob = await deps.openBlob();
    if (blob) return blob;
  } catch { /* 试下一种 */ }
  try {
    const supabase = await deps.openSupabase();
    if (supabase) return supabase;
  } catch { /* 试下一种 */ }
  let dir: string | null = null;
  try {
    dir = deps.fileDir();
  } catch {
    dir = null;
  }
  if (!dir) return null;
  try {
    return await openFileStore(dir);
  } catch {
    return null;
  }
}

export function openAccountStore(): Promise<DurableStore | null> {
  const now = Date.now();
  if (cached?.store) return Promise.resolve(cached.store);
  if (cached && now - cached.at < FAILURE_TTL_MS) return Promise.resolve(null);
  if (!inflight) {
    inflight = selectStore().then(
      (store) => {
        cached = { store, at: Date.now() };
        inflight = null;
        if (!store && !warned && process.env.NODE_ENV === "production") {
          warned = true;
          console.warn("Crow Library account store unavailable. Configure EdgeOne Blob, a reachable Supabase project, or CROW_DATA_DIR.");
        }
        return store;
      },
      () => {
        cached = { store: null, at: Date.now() };
        inflight = null;
        return null;
      },
    );
  }
  return inflight;
}

export async function accountStoreKind(): Promise<AccountStoreKind> {
  const store = await openAccountStore();
  return store?.kind ?? "unavailable";
}
