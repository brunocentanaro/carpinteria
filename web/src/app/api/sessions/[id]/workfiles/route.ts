import { NextRequest, NextResponse } from "next/server";
import { callPython } from "@/lib/python";
import { checkQuoteAccess } from "@/lib/quote-access";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const auth = await checkQuoteAccess(req, id);
    if (auth instanceof NextResponse) return auth;
    const fileId = req.nextUrl.searchParams.get("file");
    const result = await callPython({ action: "quote_workfiles", session_id: id, file_id: fileId });
    if (result.error) return NextResponse.json({ error: result.error }, { status: 404 });
    if (!fileId) return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
    const encodedName = encodeURIComponent(String(result.filename)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    return new NextResponse(new Uint8Array(Buffer.from(String(result.content), "base64")), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodedName}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "No se pudo consultar el archivo" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const auth = await checkQuoteAccess(req, id);
    if (auth instanceof NextResponse) return auth;
    const maxBytes = 5 * 1024 * 1024;
    if (Number(req.headers.get("Content-Length")) > maxBytes + 64 * 1024) {
      return NextResponse.json({ error: "Máximo 5 MB por archivo" }, { status: 413 });
    }
    const file = (await req.formData()).get("file");
    if (!(file instanceof File) || file.size < 1 || file.size > maxBytes) {
      return NextResponse.json({ error: "Seleccioná un archivo de hasta 5 MB" }, { status: 400 });
    }
    const result = await callPython({
      action: "quote_workfile_upload", session_id: id, actor: auth.user,
      filename: file.name, content: Buffer.from(await file.arrayBuffer()).toString("base64"),
    });
    return NextResponse.json(result, { status: result.error ? 400 : 201 });
  } catch {
    return NextResponse.json({ error: "No se pudo guardar el archivo" }, { status: 500 });
  }
}
