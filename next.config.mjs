/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  /* 不让 Next 改写 SDK 里的 {{PAGES_BLOB_DEPLOY_CREDENTIAL}}。
     Route Handler 部署时不会替换这个占位符；凭证注入发生在 cloud-functions 的 onRequest 里。 */
  serverExternalPackages: ["@edgeone/pages-blob"],
  /**
   * 公版全文 JSON 单本可达 3MB+，默认缓存策略会让每次打开都重新下载。
   * 这里给静态书籍数据与 PDF worker 设置长缓存，多人同时打开时走浏览器/ CDN 缓存，不再卡顿。
   */
  async headers() {
    return [
      {
        source: "/books/text/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=2592000, stale-while-revalidate=86400" }],
      },
      {
        source: "/books/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800" }],
      },
      {
        /* worker 必须走 .js 路径并显式声明脚本类型：.mjs 在部分 CDN 上会被当作
           application/octet-stream，module worker 因此加载失败。 */
        source: "/pdf.worker.min.js",
        headers: [
          { key: "Content-Type", value: "text/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        source: "/images/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800" }],
      },
    ];
  },
};
export default nextConfig;
