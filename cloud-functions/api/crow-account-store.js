/**
 * 原生 Node Cloud Function，路由 POST /api/crow-account-store。
 *
 * EdgeOne 只在这类 Makers Function（静态 import + onRequest）里替换
 * @edgeone/pages-blob 的部署凭证占位符。Next.js Route Handler
 * 即使调用同一个 getStore，占位符也不会被替换，SDK 会同步抛出 MISSING_ENVIRONMENT。
 * 账号读写因此转到这里：getStore 在平台注入凭证的运行时执行。
 *
 * 写法与官方模板一致：https://github.com/TencentEdgeOne/pages-blob-template
 * 文档：https://pages.edgeone.ai/document/node-functions
 *       https://pages.edgeone.ai/document/blob-storage
 */
import { getStore } from "@edgeone/pages-blob";
import { handleAccountBlobRequest } from "../lib/account-blob-protocol.js";

const BLOB_NAME = "crow-accounts";

function store() {
  return getStore({ name: BLOB_NAME, consistency: "strong" });
}

function envFrom(context) {
  return {
    ...(typeof process !== "undefined" && process.env ? process.env : {}),
    ...(context && context.env ? context.env : {}),
  };
}

export async function onRequest(context) {
  const request = context?.request;
  return handleAccountBlobRequest(request, {
    env: envFrom(context),
    async get(key) {
      const blob = store();
      if (key === "_probe") return blob.get(key, { type: "text", consistency: "strong" });
      return blob.get(key, { type: "json", consistency: "strong" });
    },
    async set(key, value) {
      await store().setJSON(key, value);
    },
    async delete(key) {
      await store().delete(key);
    },
  });
}

export default onRequest;
