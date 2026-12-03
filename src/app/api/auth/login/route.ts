import { NextRequest, NextResponse } from "next/server";
import { isValidEmail, normalizeEmail, verifyPassword } from "@/lib/server/accounts";
import { runWithAccountRequest } from "@/lib/server/accountStore";
import { storeDownResponse } from "@/lib/server/http";

export const runtime = "nodejs";

/** 登录：邮箱 + 上次设置的密码 */
export async function POST(req: NextRequest) {
  return runWithAccountRequest(req, () => loginWithStore(req));
}

async function loginWithStore(req: NextRequest) {
  let body: { email?: unknown; password?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "请求格式错误" }, { status: 400 }); }

  const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!isValidEmail(email)) return NextResponse.json({ error: "请输入正确的邮箱地址" }, { status: 400 });
  if (!password) return NextResponse.json({ error: "请输入密码" }, { status: 400 });

  try {
    const account = await verifyPassword(email, password);
    if (!account) {
      return NextResponse.json({ error: "账号不存在或密码错误", code: "BAD_CREDENTIALS" }, { status: 401 });
    }
    return NextResponse.json({ user: { email: account.email, nick: account.nick, verified: true } });
  } catch (error) {
    const down = storeDownResponse(error);
    if (down) return down;
    return NextResponse.json({ error: "账号服务暂不可用", code: "STORE_UNAVAILABLE" }, { status: 503 });
  }
}
