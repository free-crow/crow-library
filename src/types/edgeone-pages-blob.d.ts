declare module "@edgeone/pages-blob" {
  export interface PagesBlobStore {
    get(key: string, options?: { type?: "text" | "json"; consistency?: "strong" | "eventual" }): Promise<unknown>;
    setJSON(key: string, value: unknown, options?: { onlyIfNew?: boolean }): Promise<unknown>;
    delete(key: string): Promise<void>;
  }

  export function getStore(name: string | {
    name: string;
    projectId?: string;
    token?: string;
    consistency?: "strong" | "eventual";
  }): PagesBlobStore;
}
