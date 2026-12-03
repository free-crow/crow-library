import { NextRequest, NextResponse } from "next/server";
import { accountStoreKind, runWithAccountRequest } from "@/lib/server/accountStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 运行时配置状态（不含任何密钥内容）。accountStore 是这次真正打开的库，不是「环境变量写了就算」。 */
export async function GET(req?: NextRequest) {
  return runWithAccountRequest(req, () => statusPayload());
}

async function statusPayload() {
  const hasSMTP = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const accountStore = await accountStoreKind();
  return NextResponse.json({
    version: "1.2",
    ai: process.env.AI_API_KEY ? "live" : "demo",
    aiModel: process.env.AI_API_KEY ? (process.env.AI_MODEL || "gpt-4o-mini") : null,
    supabase: process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ? "on" : "off",
    /* 注册验证码：smtp=会发邮件，demo=只显示在页面上 */
    mail: hasSMTP ? "smtp" : process.env.RESEND_API_KEY ? "resend" : "demo",
    accountStore,
  });
}
