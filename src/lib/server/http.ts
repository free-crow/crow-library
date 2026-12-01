import { NextResponse } from "next/server";
import { StoreUnavailableError } from "./accountStore";

export const STORE_UNAVAILABLE_ERROR = "账号服务暂不可用";
export const STORE_UNAVAILABLE_CODE = "STORE_UNAVAILABLE";

/** 没有打开可用的持久化账号库时，不能伪装成「账号不存在」。 */
export function storeDownResponse(error: unknown) {
  if (!(error instanceof StoreUnavailableError)) return null;
  return NextResponse.json(
    { error: STORE_UNAVAILABLE_ERROR, code: STORE_UNAVAILABLE_CODE },
    { status: 503 },
  );
}
