export const ACCOUNT_BLOB_PATH: string;
export const MAC_HEADER: string;
export const TS_HEADER: string;

export function accountStoreKey(env: Record<string, string | undefined> | NodeJS.ProcessEnv): string;
export function signAccountBlob(key: string, ts: string, body: string): string;
export function verifyAccountBlob(key: string, ts: string | null, body: string, mac: string | null): boolean;

export interface AccountBlobDeps {
  env: Record<string, string | undefined> | NodeJS.ProcessEnv;
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export function handleAccountBlobRequest(request: Request, deps: AccountBlobDeps): Promise<Response>;
