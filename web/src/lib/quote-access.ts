import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, readSessionToken } from "@/lib/auth";
import { callPython } from "@/lib/python";

export async function checkQuoteAccess(req: NextRequest, id: string) {
  const auth = readSessionToken(req.cookies.get(AUTH_COOKIE)?.value);
  if (!auth) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  const result = await callPython({ action: "session_get", session_id: id });
  const quote = result.session as { user_id?: string; brand_id?: string } | undefined;
  if (!quote) return NextResponse.json({ error: "Cotización no encontrada" }, { status: 404 });
  if (((quote.brand_id ?? "casa") !== auth.brandId && !auth.allAccess) ||
      (auth.area !== "administracion" && quote.user_id !== auth.user)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  return auth;
}
