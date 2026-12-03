# 乌鸦的图书馆部署说明

本文面向本地试运行和正式部署。部署前请确认你有权发布站内书籍和相关内容；只有版权审核状态为“审核通过”的书才能向公众开放。

## 环境要求

- Node.js 20 LTS
- npm
- 正式启用账号与云端同步时，需要一个 Supabase 项目

## 配置环境变量

本地开发时，把 `.env.example` 复制为 `.env.local`，再按需填写自己的值。PowerShell：

```powershell
Copy-Item .env.example .env.local
```

正式部署时，在托管平台的项目环境变量设置中填写同名变量，不要把 `.env.local` 上传到代码仓库。

| 变量 | 用途 | 是否必需 |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase 项目 URL | 云端认证与同步需要 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 浏览器端 Supabase 公钥 | 云端认证与同步需要；数据库访问仍受 RLS 策略限制 |
| `SUPABASE_SERVICE_ROLE_KEY` | 服务端管理权限密钥 | 仅在服务端管理操作确实需要时配置；绝不能暴露给浏览器或提交到仓库 |
| `DATABASE_URL` | PostgreSQL 服务端直连地址 | 可选；按应用部署方式配置 |
| `AI_API_KEY` | AI 服务密钥 | 使用真实 AI 问答时需要；只放在服务端环境变量中 |
| `AI_API_BASE` | AI 服务兼容 API 的地址 | 可选；按所用服务商要求填写 |
| `AI_MODEL` | AI 模型名称 | 可选；按所用服务商要求填写 |
| `NEXT_PUBLIC_SITE_NAME` | 站点显示名称 | 可选，示例值为“乌鸦的图书馆” |
| `NEXT_PUBLIC_ADMIN_EMAILS` | 管理员邮箱，多个邮箱用逗号分隔 | 可选；留空时应用使用演示默认值，请在正式站点改为受信任的管理员邮箱 |

所有密钥和数据库凭据都应使用本机未跟踪的 `.env.local` 或托管平台的加密环境变量设置。不要粘贴到聊天、截图、公开文档或客户端变量中。`NEXT_PUBLIC_` 前缀表示变量会进入浏览器构建产物，因此只能放公开值，不能放密钥。

不配置 Supabase 时，应用可在本地演示模式运行；不配置 AI 密钥时，AI 功能使用项目提供的本地回退能力。正式部署前应确认目标环境确实配置了需要的服务。

## 发布到公网

本项目可直接部署到 Vercel。若不配置托管平台环境变量，网站会以本地演示模式运行：书库和页面可公开访问，阅读记录只保存在每位访客自己的浏览器中，真实云端登录与 AI 服务不会启用。

发布时请从 `final-version` 项目目录运行 Vercel CLI 的生产部署命令。项目中的 `.vercelignore` 会排除 `.env.local`、构建缓存、依赖目录和测试产物；不要在托管平台导入本机环境文件。首次部署需要在 Vercel 完成账号登录并创建项目；平台会提供一个可分享的 `*.vercel.app` 网址。自定义域名可之后另行绑定。

正式启用 Supabase 或真实 AI 前，必须在托管平台的环境变量设置中单独配置所需变量，并先核实公开密钥类型、RLS 策略、后台权限及删除流程。不要上传 service role key 或任何数据库密码到客户端环境变量。
## 账号存在哪里

登录状态保存在每位访客自己的浏览器里。退出登录只清除这部分本地状态，账号本身必须已经写进下面三种持久化库之一，否则下次登录不能假装「账号不存在」。

服务端按这个顺序选用**第一个真正打开**的库，并让 `/api/status` 的 `accountStore` 返回该结果：

1. **EdgeOne Blob**（`edgeone-blob`）。不需要把 Blob 令牌写进仓库或控制台。`@edgeone/pages-blob` 只在占位符 `{{PAGES_BLOB_DEPLOY_CREDENTIAL}}` 被部署替换，或同时提供 `PAGES_BLOB_DEPLOY_CREDENTIAL` 与 `PAGES_PROJECT_ID` 时才能 `getStore`。Next.js Route Handler 不会做这次替换（`serverExternalPackages` 也会保住占位符），缺凭证时 SDK 同步抛出 `MISSING_ENVIRONMENT`，日志里会有这个 code 和 message。正式站点因此把账号读写转到原生 Cloud Function `cloud-functions/api/crow-account-store.js`（`POST /api/crow-account-store`）：它静态 `import { getStore } from "@edgeone/pages-blob"` 并在 `onRequest` 里调用 `getStore({ name: "crow-accounts", consistency: "strong" })`，由 EdgeOne 在 Makers Function 里注入凭证。Next.js 用已经配置的 `SMTP_PASS`（或可选的 `CROW_ACCOUNT_STORE_KEY`）给这次内部调用签名，避免把密码哈希暴露成公开接口。读写使用强一致，避免刚注册完立刻登录还读不到。
2. **Supabase**（`supabase`）。`NEXT_PUBLIC_SUPABASE_URL` 和 anon key 或 service role key 都已设置，并且在超时内能查询到 `crow_accounts`。只配置了 URL、域名不存在、或表还没建，都不算打开。请执行 `supabase/accounts.sql`（含密码重置需要的 update 策略）。已有项目要补一次 `crow_accounts_update` 策略，或改用 service role key。
3. **文件目录**（`file`）。开发环境使用项目下的 `.data/`。生产环境只有显式设置 `CROW_DATA_DIR`（指向一块会保留的磁盘）才使用文件。

都不可用时，注册、登录、验证码和重置密码返回 HTTP 503，正文是「账号服务暂不可用」，代码 `STORE_UNAVAILABLE`。生产进程不会把项目里的 `.data` 或进程内存写成「注册成功」。探测超时默认 3 秒，可用 `CROW_ACCOUNT_STORE_TIMEOUT_MS` 调整。

部署到 EdgeOne 并自动发布后，用下面三步确认 Blob 已经接上，而不是只看 Supabase 环境变量：

1. `GET https://crowlibrary.top/api/status` 的 `accountStore` 为 `edgeone-blob`。`supabase: "on"` 只说明公开环境变量存在，不代表 `crow_accounts` 能用。
2. EdgeOne Blob 控制台出现命名空间 `crow-accounts`，并且 Blob 操作次数不再是 0。
3. 新注册一个账号，退出登录后再用同一邮箱和密码登录，仍然能进入。退出登录只清浏览器本地状态。

如果仍是 `unavailable`，在函数日志里查找 `Crow Library EdgeOne Blob open failed`。`MISSING_ENVIRONMENT` / `Missing: deployCredential` 表示这次 `getStore` 没拿到平台凭证；`function open failed` 表示 Next.js 没能调用到上面的 Cloud Function。

## 初始化 Supabase

1. 在 Supabase 控制台创建项目，并在项目的 API 设置中取得 Project URL 和 anon key。
2. 打开 Supabase SQL Editor。
3. 将仓库中的 `supabase/schema.sql` 完整粘贴并执行。该脚本会建立用户、书籍、版权审核记录、阅读进度、历史、收藏、书单、学习计划及 AI 管理相关表，并启用相应的行级安全策略。
4. 在 Supabase Auth 中按站点需要设置邮箱验证和邮件配置。
5. 将 URL 和 anon key 配入站点环境变量；只有服务端确实需要管理权限时才设置 service role key，并确保其不进入客户端。

书籍文件应继续使用受控存储权限。部署时不要把未经核验的非公版文件、授权邮件、截图或用户数据放进公开仓库或公开存储桶。

## 安装、检查与启动

在项目根目录运行：

```powershell
npm install
npm run lint
npm run build
npm start
```

开发时可运行 `npm run dev`，默认打开 `http://localhost:3000`。生产环境先完成构建，再用 `npm start` 启动 Next.js 服务；部署平台也可以分别执行构建命令 `npm run build` 和启动命令 `npm start`。

## AI 服务配置

AI 能力通过服务端 API 路由调用。按所选服务商的格式配置 `AI_API_KEY`，必要时同时配置 `AI_API_BASE` 和 `AI_MODEL`。密钥不得使用 `NEXT_PUBLIC_` 前缀，也不要写入源码、提交记录或客户端请求。配置完成后，检查 `/ask` 的回答是否仍限制在已审核通过且明确允许 AI 处理的书籍范围内。

AI 只用于摘要、解释和必要的短引用，不得用于输出整章或整本书的原文。额度与版权授权设置应按实际服务条款和书籍许可配置。

## 发布前检查

- 确认生产环境变量齐全且没有密钥进入客户端构建产物。
- 确认 Supabase 初始化成功，登录、阅读数据和 RLS 权限符合预期。
- 确认只有“审核通过”的书籍对公众开放，投诉或撤销审核的书籍已下架。
- 在目标部署环境检查首页、图书馆、书籍详情、TXT / EPUB / PDF 阅读器、书架、`/ask`、`/plan` 和 `/admin`。
- 保留回滚版本和数据库备份；数据库迁移应先在测试项目验证，再用于正式项目。
