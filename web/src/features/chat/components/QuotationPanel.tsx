"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { Check, FileSpreadsheet, FileText, MessageSquareText, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  HardwarePriceSchema,
  type HardwarePriceValues,
  type MolduraQuote,
  type QuotationItem,
  type Session,
} from "../schemas";
import { ItemCard } from "./ItemCard";
import { QuoteWorkfiles } from "./QuoteWorkfiles";
import {
  deleteItem,
  listBoards,
  patchSession,
  qk,
  setHardwarePrice,
  setItemPlaca,
} from "../api";

// ---------------------------------------------------------------------------
// Currency formatting (uy-style: "1.234,56")
// ---------------------------------------------------------------------------

function fmtUYU(n: number): string {
  return n.toLocaleString("es-UY", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtDim(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, "");
}

function fmtMeasureMm(n: number | undefined): string {
  if (!n || n <= 0) return "";
  return `${fmtDim(n / 1000)} m`;
}

function uniqueWords(parts: string[]): string[] {
  const seen = new Set<string>();
  return parts.filter((part) => {
    const value = part.trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function itemMaterialLabel(item: QuotationItem): string {
  const material = item.material.trim();
  const color = item.color.trim();
  const colorAlreadyIncluded = color && material.toLowerCase().includes(color.toLowerCase());
  return [
    ...uniqueWords([material, colorAlreadyIncluded ? "" : color]),
    item.thickness_mm ? `${fmtDim(item.thickness_mm)} mm` : "",
  ].filter(Boolean).join(" ");
}

function itemClientLabel(item: QuotationItem): string {
  const dims = item.dimensions || {};
  const measures = [
    fmtMeasureMm(dims.width_mm),
    fmtMeasureMm(dims.height_mm),
    fmtMeasureMm(dims.depth_mm),
  ].filter(Boolean);
  const material = itemMaterialLabel(item);
  return [
    item.quantity > 1 ? `* ${item.quantity} unidades de ${item.name || "mueble"}` : `* ${item.name || "mueble"}`,
    measures.length ? `medidas ${measures.join(" x ")}` : "",
    material ? `en ${material}` : "",
  ].filter(Boolean).join(", ");
}

function itemApprovalKey(item: QuotationItem) {
  return `item:${item.code}`;
}

function molduraApprovalKey(_quote: MolduraQuote, index: number) {
  return `moldura:${index}`;
}

function productApprovalKeys(session: Session) {
  return [
    ...session.items.map(itemApprovalKey),
    ...(session.moldura_quotes ?? []).map(molduraApprovalKey),
  ];
}

function approvedTaxMode(session: Session, key: string): "plus" | "included" {
  return session.approved_quote_tax_modes[key] ?? (key.startsWith("moldura:") ? "included" : "plus");
}

function approvedGrossAmount(session: Session, key: string, amount = session.approved_quote_amounts[key] ?? 0): number {
  const quantity = session.approved_quote_price_modes[key] === "unit" ? (session.approved_quote_quantities[key] ?? 1) : 1;
  const net = amount * quantity;
  return approvedTaxMode(session, key) === "plus" ? Math.round(net * 1.22 * 100) / 100 : net;
}

function approvedTaxLabel(session: Session, key: string): string {
  return approvedTaxMode(session, key) === "plus" ? "+ IVA" : "IVA incluido";
}

function approvedQuoteTotalLabel(session: Session) {
  const keys = productApprovalKeys(session);
  const usdKeys = keys.filter((key) => session.approved_quote_usd[key]);
  const uyKeys = keys.filter((key) => !session.approved_quote_usd[key]);
  const usdTotal = usdKeys.reduce((sum, key) => sum + approvedGrossAmount(session, key, session.approved_quote_usd[key].amount), 0);
  const uyuTotal = uyKeys.reduce((sum, key) => sum + approvedGrossAmount(session, key), 0);
  return [usdKeys.length ? `USD ${fmtUYU(usdTotal)}` : "", uyKeys.length ? `UYU ${fmtUYU(uyuTotal)}` : ""].filter(Boolean).join(" + ");
}

function allProductsApproved(session: Session) {
  const keys = productApprovalKeys(session);
  return keys.length > 0 && keys.every((key) => (session.approved_quote_amounts[key] ?? 0) > 0);
}

function buildClientMessage(session: Session, grand: number): string {
  const approvedPriceLabel = (key: string) => {
    const usd = session.approved_quote_usd[key];
    return usd ? `USD ${fmtUYU(usd.amount)}` : `UYU ${fmtUYU(session.approved_quote_amounts[key])}`;
  };
  const itemLines = session.items.map((item) => {
    const approved = session.approved_quote_amounts[itemApprovalKey(item)];
    const key = itemApprovalKey(item);
    const quantity = session.approved_quote_quantities[key] ?? item.quantity;
    const priceDetail = session.approved_quote_price_modes[key] === "unit" ? ` unitarios × ${fmtDim(quantity)}` : " total";
    const note = session.approved_quote_notes[key]?.trim();
    const delivery = session.approved_quote_delivery_terms[key]?.trim();
    return `${itemClientLabel(item)}${approved ? ` — ${approvedPriceLabel(key)}${priceDetail} ${approvedTaxLabel(session, key)}` : ""}${note ? `\n  Aclaración: ${note}` : ""}${delivery ? `\n  Plazo de entrega: ${delivery}` : ""}`;
  });
  const molduraLines = (session.moldura_quotes ?? []).map((quote, index) => {
    const qty = quote.quantity > 1 ? `${fmtDim(quote.quantity)} ${quote.unit}` : quote.unit;
    const approved = session.approved_quote_amounts[molduraApprovalKey(quote, index)];
    const key = molduraApprovalKey(quote, index);
    const quantity = session.approved_quote_quantities[key] ?? quote.quantity;
    const priceDetail = session.approved_quote_price_modes[key] === "unit" ? ` unitarios × ${fmtDim(quantity)}` : " total";
    const note = session.approved_quote_notes[key]?.trim();
    const delivery = session.approved_quote_delivery_terms[key]?.trim();
    return `* ${qty} de ${quote.description || quote.family}, en ${quote.material || "material solicitado"}${approved ? ` — ${approvedPriceLabel(key)}${priceDetail} ${approvedTaxLabel(session, key)}` : ""}${note ? `\n  Aclaración: ${note}` : ""}${delivery ? `\n  Plazo de entrega: ${delivery}` : ""}`;
  });
  const firstItem = session.items[0];
  const materialHint = firstItem ? itemMaterialLabel(firstItem) : "";
  const services = session.additional_services;
  const finish = services.painting
    ? "pintura"
    : services.varnishing
      ? "barnizado"
      : services.polishing
        ? "lustrado"
        : services.lacquering
          ? "laqueado"
          : "";
  const extras = [
    services.rectification ? "rectificacion de medidas incluida" : "",
    finish ? `terminacion con ${finish}` : "",
    services.installation ? "colocacion incluida" : "",
    session.destination ? `envio a ${session.destination}` : "",
  ].filter(Boolean);

  const product = [...itemLines, ...molduraLines].join("\n");
  const technicalLine = session.items.length
    ? `La fabricacion se plantea a medida, en base a lo solicitado, material ${materialHint || "definido para el trabajo"}, buscando que quede firme y prolijo.`
    : "La cotizacion contempla el material solicitado, preparacion, cortes y terminacion necesaria para entregar el trabajo prolijo y listo para usar.";

  return [
    "Hola, como estas? Te paso la cotizacion por el trabajo:",
    product,
    technicalLine,
    extras.length ? `Tambien queda contemplado: ${extras.join(", ")}.` : "",
    allProductsApproved(session) ? `El valor final es de ${approvedQuoteTotalLabel(session)} (IVA incluido).` : `El valor estimado es de UYU ${fmtUYU(grand)} + IVA.`,
    "Mencionanos cualquier ajuste y lo revisamos.",
  ].filter(Boolean).join("\n\n");
}

function compactAge(value: string | null | undefined) {
  if (!value) return "";
  const diff = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(diff)) return "";
  const minutes = Math.max(0, Math.floor(diff / 60000));
  if (minutes < 1) return "ahora";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} mes`;
  return `${Math.floor(days / 365)} a`;
}

// ---------------------------------------------------------------------------
// Root panel
// ---------------------------------------------------------------------------

export function QuotationPanel({ session, isAdmin = false, canManageProducts = false, focusSend = false, onSent }: {
  session: Session | null; isAdmin?: boolean; canManageProducts?: boolean; focusSend?: boolean; onSent?: () => void;
}) {
  if (!session) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        La cotización aparece acá una vez que arranques la conversación.
        Subí un pliego o pedile algo al chat.
      </div>
    );
  }
  const itemsGrand = session.items.reduce(
    (s, it) => s + (it.last_quote?.total_with_hardware ?? 0) * it.quantity,
    0,
  );
  const moldurasGrand = (session.moldura_quotes ?? []).reduce(
    (s, quote) => s + quote.total,
    0,
  );
  const grand = itemsGrand + moldurasGrand;
  return (
    <div className="p-5 space-y-5">
      <header className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Cotización</h2>
        <span className="max-w-[220px] truncate font-mono text-[10px] text-muted-foreground">
          {session.id}
        </span>
      </header>

      {focusSend && <SendingPanel key={session.id} session={session} onSent={onSent} />}
      <OrderProgress session={session} grand={grand} />
      <OrderPaperPanel
        key={`${session.id}:${session.client_details_confirmed}:${session.client_name}:${session.client_phone}:${session.order_summary}`}
        session={session}
      />
      {canManageProducts ? <QuoteWorkfiles key={session.id} sessionId={session.id} /> : null}
      {session.order_number && <FactoryOrderHeader session={session} grand={grand} />}
      <GlobalsPanel session={session} />
      <PendingPanel session={session} />
      <ItemsList session={session} defaultOpen={!!session.order_number} isAdmin={isAdmin} canManageProducts={canManageProducts} />
      <MolduraQuotesPanel session={session} isAdmin={isAdmin} canManageProducts={canManageProducts} />
      <Footer grand={grand} session={session} isAdmin={isAdmin} focusSend={focusSend} onSent={onSent} />
    </div>
  );
}

function SendingPanel({ session, onSent }: { session: Session; onSent?: () => void }) {
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState(false);
  const items = [
    ...session.items.map((item) => ({ key: itemApprovalKey(item), name: item.name || item.code })),
    ...(session.moldura_quotes ?? []).map((quote, index) =>
      ({ key: molduraApprovalKey(quote, index), name: quote.description || quote.family || "Moldura" })),
  ];
  const pricesReady = allProductsApproved(session);
  const requestReady = isRequestComplete(session);
  const send = useMutation({
    mutationFn: () => patchSession(session.id, { client_sent: true }),
    onSuccess: (updated) => {
      queryClient.setQueryData(qk.session(session.id), updated);
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (updated.client_sent) onSent?.();
    },
  });
  async function copyMessage() {
    const message = buildClientMessage(session, 0);
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      window.prompt("Copiar mensaje para cliente", message);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Precios para enviar al cliente</CardTitle>
        {session.client_name && <div className="text-sm text-muted-foreground">{session.client_name}</div>}
      </CardHeader>
      <CardContent className="space-y-4">
        {items.length ? (
          <ul className="divide-y rounded-md border px-3">
            {items.map(({ key, name }) => {
              const usd = session.approved_quote_usd[key];
              const amount = usd?.amount ?? session.approved_quote_amounts[key];
              const unit = session.approved_quote_price_modes[key] === "unit";
              return (
                <li key={key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                  <span className="min-w-0 break-words font-medium">{name}</span>
                  {amount > 0 ? (
                    <span className="tabular-nums">
                      <strong>{usd ? "USD" : "UYU"} {fmtUYU(amount)}</strong>
                      <span className="ml-1.5 text-xs text-muted-foreground">
                        {unit ? `unitario × ${fmtDim(session.approved_quote_quantities[key] ?? 1)} · ` : ""}{approvedTaxLabel(session, key)}
                      </span>
                    </span>
                  ) : <span className="text-xs text-muted-foreground">Precio pendiente</span>}
                </li>
              );
            })}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No hay artículos con precio avalado.</p>}
        {pricesReady && (
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-sm text-muted-foreground">Total con IVA</span>
            <strong className="text-lg tabular-nums">{approvedQuoteTotalLabel(session)}</strong>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={!pricesReady || !requestReady || send.isPending} onClick={() => send.mutate()}>
            <Check className="size-4" /> {send.isPending ? "Guardando…" : "Marcar enviado al cliente"}
          </Button>
          <Button type="button" variant="outline" disabled={!pricesReady} onClick={copyMessage}>
            <MessageSquareText className="size-4" /> {copied ? "Mensaje copiado" : "Copiar mensaje para el cliente"}
          </Button>
          <span className="basis-full text-xs text-muted-foreground">
            {!pricesReady ? "Falta avalar el precio de todos los artículos." : !requestReady
              ? "Completá y confirmá los datos de la solicitud." : "Usalo después de enviar el presupuesto. No envía ningún mensaje."}
          </span>
        </div>
        {send.error && <p role="alert" className="text-xs text-destructive">{send.error.message}</p>}
      </CardContent>
    </Card>
  );
}

function MolduraQuotesPanel({ session, isAdmin, canManageProducts }: { session: Session; isAdmin: boolean; canManageProducts: boolean }) {
  const quotes = session.moldura_quotes ?? [];
  if (quotes.length === 0) return null;

  const total = quotes.reduce((sum, q) => sum + q.total, 0);
  return (
    <Card>
      <CardHeader className="pb-3">
        <div>
          <CardTitle className="text-xs uppercase text-muted-foreground">
            Molduras cotizadas ({quotes.length})
          </CardTitle>
          <div className="mt-1 text-xl font-bold tabular-nums">UYU {fmtUYU(total)}</div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {quotes.map((quote, index) => ({ quote, index })).reverse().map(({ quote, index }) => (
          <MolduraQuoteRow key={`${quote.created_at ?? ""}-${index}`} quote={quote} session={session} quoteIndex={index} isAdmin={isAdmin} canManageProducts={canManageProducts} />
        ))}
      </CardContent>
    </Card>
  );
}

function MolduraQuoteRow({ quote, session, quoteIndex, isAdmin, canManageProducts }: {
  quote: MolduraQuote; session: Session; quoteIndex: number; isAdmin: boolean; canManageProducts: boolean;
}) {
  const unit = quote.unit === "metro" ? "m" : "varilla";
  const title = molduraProductTitle(quote);
  return (
    <div className="rounded border bg-background px-3 py-2 text-sm">
      <div className="flex items-start gap-3">
        <MolduraProfileSvg quote={quote} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-semibold truncate">
                {title}
              </div>
              <div className="text-xs text-muted-foreground truncate">
                {quote.description}
              </div>
            </div>
            <Badge variant={quote.estimated ? "secondary" : "outline"}>
              {quote.estimated ? "estimativo" : "listado"}
            </Badge>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
            <div>
              <span className="text-muted-foreground">Cant.</span>{" "}
              <span className="font-medium">{quote.quantity} {unit}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Unit.</span>{" "}
              <span className="font-medium">UYU {fmtUYU(quote.unit_price)}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Total</span>{" "}
              <span className="font-medium">UYU {fmtUYU(quote.total)}</span>
            </div>
          </div>
          {quote.source && (
            <div className="mt-1 text-xs text-muted-foreground">
              Fuente: {quote.source}
            </div>
          )}
        </div>
      </div>
      <ApprovedQuoteEditor
        session={session}
        approvalKey={molduraApprovalKey(quote, quoteIndex)}
        calculatedAmount={quote.total}
        defaultQuantity={quote.quantity}
        isAdmin={isAdmin}
        canManageProducts={canManageProducts}
      />
    </div>
  );
}

function molduraProductTitle(quote: MolduraQuote) {
  const text = `${quote.code} ${quote.family} ${quote.description} ${quote.material}`.toLowerCase();
  const material = text.includes("impc")
    ? "PINO NACIONAL"
    : text.includes("imp") || text.includes("euca")
      ? "EUCALYPTUS"
      : text.includes("nac") || text.includes("pino")
        ? "PINO NACIONAL"
        : "";
  const model = `${quote.description}`.match(/n[°º]?\s*\.?\s*(\d+)/i)?.[1];
  if (text.includes("contravidrio")) {
    const no = model ? ` No. ${model}` : "";
    const mat = material ? ` ${material}` : "";
    return `CONTRAVIDRIO ${fmtDim(quote.width_mm)}x${fmtDim(quote.height_mm)}mm LA VARILLA 3.30mts${no}${mat}`;
  }
  if (text.includes("contramarco")) {
    const finger = text.includes("finger") ? ` Finger ${text.includes("n2") ? "N2" : "N1"}` : "";
    const length = finger ? "3.05mts" : "3.30mts";
    const mat = material ? ` ${material}` : "";
    return `CONTRAMARCO ${fmtDim(quote.width_mm)}x${fmtDim(quote.height_mm)}MM LA VARILLA ${length}${finger}${mat}`;
  }
  if (text.includes("media caña") || text.includes("media cana")) {
    const model = `${quote.description}`.match(/n[°º]?\s*\.?\s*([A-Za-z0-9-]+)/i)?.[1];
    const no = model ? ` No. ${model}` : "";
    const mat = material ? ` ${material}` : "";
    return `MEDIA CAÑA ${fmtDim(quote.width_mm)}x${fmtDim(quote.height_mm)}mm LA VARILLA 3.30mts${no}${mat}`;
  }
  if (text.includes("cuadro")) {
    const model = `${quote.description}`.match(/n[°º]?\s*\.?\s*([A-Za-z0-9-]+)/i)?.[1];
    const no = model ? ` No. ${model}` : "";
    const mat = material ? ` ${material}` : "";
    return `MOLDURA P/CUADRO${no} LA VARILLA 3.30mts${mat}`;
  }
  if (text.includes("montante")) {
    const mat = material ? ` ${material}` : "";
    return `MONTANTE ${fmtDim(quote.width_mm)}x${fmtDim(quote.height_mm)}MM LA VARILLA 3.30mts${mat}`;
  }
  return `${quote.family || "Moldura"} ${fmtDim(quote.width_mm)}x${fmtDim(quote.height_mm)} mm`;
}

function molduraProfileKind(quote: MolduraQuote) {
  const text = `${quote.family} ${quote.description}`.toLowerCase();
  if (text.includes("barrote")) return "barrote";
  if (text.includes("zocal")) return "zocalo";
  if (text.includes("contravidrio")) {
    const model = text.match(/n[°º]?\s*\.?\s*(\d+)/)?.[1];
    if (model && ["1", "2", "31", "113", "137", "180", "229", "299", "410", "411", "412"].includes(model)) {
      return `contravidrio-${model}`;
    }
    return "contravidrio";
  }
  if (text.includes("contramarco")) {
    const minor = Math.min(quote.width_mm, quote.height_mm);
    if (text.includes("finger") || minor === 7 || minor === 9) {
      return text.includes("n2") ? "contramarco-finger-n2" : "contramarco-finger-n1";
    }
    if (minor <= 6) return "contramarco-canal";
    return "contramarco-nariz";
  }
  if (text.includes("media cana")) {
    const model = text.match(/n[°º]?\s*\.?\s*([a-z0-9-]+)/)?.[1];
    if (model) {
      if (["17", "38", "39", "50", "101", "101-a", "101a", "z-4", "z-6", "7-6"].includes(model)) return "media-cana-alta";
      if (["28", "30", "32", "33", "34", "35", "36"].includes(model)) return "media-cana-larga";
      if (["113", "229", "48", "4"].includes(model)) return "media-cana-cuadrada";
    }
    if (Math.abs(quote.width_mm - quote.height_mm) < 1) return "media-cana-cuadrada";
    if (Math.max(quote.width_mm, quote.height_mm) / Math.max(Math.min(quote.width_mm, quote.height_mm), 1) > 2) return "media-cana-larga";
    return "media-cana";
  }
  if (text.includes("cuadro")) {
    const model = text.match(/n[°º]?\s*\.?\s*([a-z0-9-]+)/)?.[1];
    if (model && ["118", "131", "133", "203", "213-a", "213a", "224", "232", "234", "45", "53", "57", "60", "63", "95", "z-1"].includes(model)) {
      return `cuadro-${model.replace("-a", "a")}`;
    }
    return "cuadro";
  }
  if (text.includes("montante")) return "montante";
  if (text.includes("liston") || text.includes("tabla")) return "liston";
  return "moldura";
}

function MolduraProfileSvg({ quote }: { quote: MolduraQuote }) {
  const kind = molduraProfileKind(quote);
  const baseKind = kind.startsWith("contravidrio-") ? "contravidrio" : kind.startsWith("contramarco-") ? "contramarco" : kind;
  const widthLabel = `${fmtDim(quote.width_mm)} mm`;
  const heightLabel = `${fmtDim(quote.height_mm)} mm`;
  const listonW = baseKind === "liston" ? Math.max(22, Math.min(86, 86 * quote.width_mm / Math.max(quote.width_mm, quote.height_mm, 1))) : 58;
  const listonH = baseKind === "liston" ? Math.max(22, Math.min(66, 66 * quote.height_mm / Math.max(quote.width_mm, quote.height_mm, 1))) : 38;
  const listonX = 90 - listonW / 2;
  const listonY = 51 - listonH / 2;
  const label =
    kind === "barrote" ? `Ø ${fmtDim(Math.max(quote.width_mm, quote.height_mm))}` :
    `${fmtDim(quote.width_mm)} x ${fmtDim(quote.height_mm)}`;
  const hatch = (
    <pattern id={`hatch-${quote.code || quote.created_at || kind}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="6" stroke="#9a4a14" strokeWidth="1" />
    </pattern>
  );
  const patternId = `url(#hatch-${quote.code || quote.created_at || kind})`;
  const common = { fill: patternId, stroke: "#9a4a14", strokeWidth: 2 };
  return (
    <svg className="h-24 w-28 shrink-0 rounded bg-slate-50" viewBox="0 0 150 116" role="img" aria-label={`Perfil ${kind}`}>
      <defs>{hatch}</defs>
      {kind === "barrote" && (
        <>
          <path d="M73 28 L126 38 L126 72 L73 82 Z" fill="#ffe2b7" stroke="#9a4a14" strokeWidth="2" />
          <path d="M73 28 C47 28 47 82 73 82 C99 82 99 28 73 28 Z" {...common} />
          <path d="M73 28 C94 34 94 76 73 82" fill="none" stroke="#9a4a14" strokeWidth="2" opacity="0.55" />
          <line x1="86" y1="33" x2="126" y2="40" stroke="#c98a54" strokeWidth="1.5" opacity="0.7" />
          <line x1="88" y1="76" x2="126" y2="69" stroke="#c98a54" strokeWidth="1.5" opacity="0.7" />
        </>
      )}
      {kind === "zocalo" && <path d="M76 16 C98 19 106 35 99 49 C96 56 108 64 106 82 L71 82 C67 67 74 59 77 49 L72 42 C77 34 70 26 76 16 Z" {...common} />}
      {kind === "contramarco-nariz" && (
        <>
          <path d="M50 58 L118 36 L126 46 L60 72 Z" fill="#ffe2b7" stroke="#9a4a14" strokeWidth="2" />
          <path d="M48 50 L116 28 L126 37 L58 63 Z" fill="#fff3e3" stroke="#9a4a14" strokeWidth="2" />
          <path d="M57 43 L98 31 L106 35 L65 48 Z" fill="none" stroke="#9a4a14" strokeWidth="2" />
          <path d="M67 53 L107 40" fill="none" stroke="#c98a54" strokeWidth="2" />
          <path d="M80 49 L113 38" fill="none" stroke="#c98a54" strokeWidth="1.5" />
          <path d="M48 50 C42 53 42 61 49 64 L58 63 C53 59 53 54 58 51 Z" {...common} />
        </>
      )}
      {kind === "contramarco-canal" && (
        <>
          <path d="M48 65 L122 38 L128 48 L58 78 Z" fill="#ffe2b7" stroke="#9a4a14" strokeWidth="2" />
          <path d="M50 55 L120 30 L127 40 L57 68 Z" fill="#fff3e3" stroke="#9a4a14" strokeWidth="2" />
          <path d="M70 53 L111 39" stroke="#9a4a14" strokeWidth="2" />
          <path d="M76 59 L116 46" stroke="#9a4a14" strokeWidth="2" />
          <path d="M47 54 C41 57 42 66 50 69 L58 68 C52 63 53 58 59 55 Z" {...common} />
        </>
      )}
      {(kind === "contramarco-finger-n1" || kind === "contramarco-finger-n2") && (
        <>
          <path d="M48 62 L122 38 L129 49 L60 78 Z" fill="#ffe2b7" stroke="#9a4a14" strokeWidth="2" />
          <path d="M48 53 L120 29 L128 39 L57 66 Z" fill="#fff3e3" stroke="#9a4a14" strokeWidth="2" />
          <path d={kind === "contramarco-finger-n2" ? "M62 51 L98 39 L111 45 L73 58 Z" : "M62 53 L104 40"} stroke="#9a4a14" strokeWidth="2" fill="none" />
          <path d="M48 53 C42 56 42 64 50 68 L57 66 C53 61 53 56 58 53 Z" {...common} />
        </>
      )}
      {kind === "contravidrio-113" && (
        <>
          <path d="M55 42 L120 26 L127 37 L64 61 Z" fill="#ffe2b7" stroke="#9a4a14" strokeWidth="2" />
          <path d="M55 42 L64 61 L48 64 C43 56 45 48 55 42 Z" {...common} />
          <line x1="72" y1="42" x2="108" y2="32" stroke="#c98a54" strokeWidth="1.5" />
        </>
      )}
      {kind === "contravidrio-137" && (
        <>
          <path d="M57 32 C63 22 78 20 88 30 L125 38 L125 68 L56 68 Z" fill="#ffe2b7" stroke="#9a4a14" strokeWidth="2" />
          <path d="M56 32 C81 28 81 70 56 68 Z" {...common} />
          <line x1="82" y1="34" x2="122" y2="41" stroke="#c98a54" strokeWidth="1.5" />
        </>
      )}
      {kind === "contravidrio-229" || kind === "contravidrio-299" ? (
        <path d="M54 68 L122 68 L122 46 C93 47 83 55 74 68 Z" {...common} />
      ) : null}
      {kind === "contravidrio-1" && <path d="M58 68 L122 68 L104 34 L76 34 Z" {...common} />}
      {kind === "contravidrio-2" && <path d="M56 68 L124 68 L106 30 L76 30 L76 44 L66 44 Z" {...common} />}
      {kind === "contravidrio-31" && <path d="M54 66 L124 66 L124 48 L68 48 L68 38 L54 38 Z" {...common} />}
      {kind === "contravidrio-180" && <path d="M56 70 L120 70 L120 48 C102 36 78 36 56 48 Z" {...common} />}
      {["contravidrio-410", "contravidrio-411", "contravidrio-412"].includes(kind) && <path d="M55 70 L124 70 L112 38 L70 38 Z" {...common} />}
      {kind === "contravidrio" && <path d="M64 66 L111 66 L100 28 L76 28 Z" {...common} />}
      {kind === "media-cana" && <path d="M62 74 L114 74 L114 46 A26 26 0 0 0 62 46 Z" {...common} />}
      {kind === "media-cana-cuadrada" && (
        <>
          <path d="M60 74 L120 74 L120 50 A30 30 0 0 0 60 50 Z" {...common} />
          <line x1="67" y1="68" x2="113" y2="68" stroke="#c98a54" strokeWidth="1.5" />
        </>
      )}
      {kind === "media-cana-larga" && (
        <>
          <path d="M54 74 L126 74 L113 52 A31 31 0 0 0 67 52 Z" {...common} />
          <line x1="66" y1="68" x2="116" y2="68" stroke="#c98a54" strokeWidth="1.5" />
        </>
      )}
      {kind === "media-cana-alta" && (
        <>
          <path d="M56 80 L120 80 L120 34 L111 34 A32 32 0 0 0 65 52 L56 52 Z" {...common} />
          <path d="M62 70 L114 70" stroke="#c98a54" strokeWidth="1.5" />
          <path d="M64 75 L116 75" stroke="#c98a54" strokeWidth="1.5" />
        </>
      )}
      {kind === "liston" && <rect x={listonX} y={listonY} width={listonW} height={listonH} rx="2" {...common} />}
      {kind === "montante" && (
        <>
          <rect x="34" y="38" width="96" height="34" rx="2" fill="#fff3e3" stroke="#9a4a14" strokeWidth="2" />
          {Array.from({ length: 3 }).map((_, i) => {
            const x = 50 + i * 26;
            return (
              <g key={x} transform={`rotate(-28 ${x + 12} 55)`}>
                <rect x={x} y="50" width="24" height="10" rx="5" fill={patternId} stroke="#9a4a14" strokeWidth="1.8" />
                <ellipse
                  cx={x + 5}
                  cy="55"
                  rx="5"
                  ry="5"
                  fill={patternId}
                  stroke="#9a4a14"
                  strokeWidth="1.8"
                />
                <ellipse
                  cx={x + 19}
                  cy="55"
                  rx="5"
                  ry="5"
                  fill={patternId}
                  stroke="#9a4a14"
                  strokeWidth="1.8"
                />
              </g>
            );
          })}
        </>
      )}
      {kind === "moldura" && <path d="M65 22 L108 22 C100 34 102 44 112 52 C98 58 98 68 107 80 L65 80 Z" {...common} />}
      {kind.startsWith("cuadro-") && (
        <path
          d={
            ["cuadro-203", "cuadro-224", "cuadro-232"].includes(kind)
              ? "M54 78 L82 24 C92 37 104 48 126 51 L126 64 L111 64 L111 75 L94 75 L94 84 L54 84 Z"
              : ["cuadro-45"].includes(kind)
                ? "M54 82 L54 36 L72 18 L116 18 L126 32 L104 42 L92 66 L126 66 L126 82 Z"
                : ["cuadro-57"].includes(kind)
                  ? "M54 78 L72 44 L92 30 L108 50 L126 44 L126 64 L108 70 L96 82 L54 82 Z"
                  : ["cuadro-z1"].includes(kind)
                    ? "M58 84 L58 24 L72 24 L72 45 L104 68 L122 68 L122 80 L88 80 L88 84 Z"
                    : ["cuadro-234"].includes(kind)
                      ? "M60 82 L60 28 L76 28 L76 46 L102 58 L124 58 L124 70 L96 70 L96 82 Z"
                      : "M56 80 L56 28 C72 18 84 24 88 38 C101 42 104 50 124 50 L124 64 L108 64 L108 76 L86 76 L86 84 L56 84 Z"
          }
          {...common}
        />
      )}
      {kind === "cuadro" && <path d="M56 80 L56 28 C72 18 84 24 88 38 C101 42 104 50 124 50 L124 64 L108 64 L108 76 L86 76 L86 84 L56 84 Z" {...common} />}
      <line x1="55" y1="92" x2="125" y2="92" stroke="#64748b" strokeWidth="1.5" />
      <line x1="55" y1="86" x2="55" y2="98" stroke="#64748b" strokeWidth="1.5" />
      <line x1="125" y1="86" x2="125" y2="98" stroke="#64748b" strokeWidth="1.5" />
      <text x="90" y="108" textAnchor="middle" fontSize="10" fill="#334155">{baseKind === "barrote" ? label : widthLabel}</text>
      {baseKind !== "barrote" && (
        <>
          <line x1="30" y1="18" x2="30" y2="84" stroke="#64748b" strokeWidth="1.5" />
          <line x1="23" y1="18" x2="37" y2="18" stroke="#64748b" strokeWidth="1.5" />
          <line x1="23" y1="84" x2="37" y2="84" stroke="#64748b" strokeWidth="1.5" />
          <text x="15" y="51" transform="rotate(-90 15 51)" textAnchor="middle" fontSize="10" fill="#334155">{heightLabel}</text>
        </>
      )}
    </svg>
  );
}

function FactoryOrderHeader({ session, grand }: { session: Session; grand: number }) {
  const totalPieces = session.items.reduce(
    (sum, item) => sum + item.pieces.reduce((pieceSum, piece) => pieceSum + piece.quantity, 0),
    0,
  );
  const totalHardware = session.items.reduce(
    (sum, item) => sum + item.hardware.reduce((hwSum, hw) => hwSum + hw.quantity, 0),
    0,
  );
  const orderAge = compactAge(session.order_created_at);
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-xs uppercase text-muted-foreground">
          Orden de fabrica
        </CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-4 gap-3 text-sm">
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Nro. orden</div>
          <div className="font-semibold">{session.order_number}</div>
          {orderAge && (
            <div className="text-[10px] text-muted-foreground">{orderAge}</div>
          )}
        </div>
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Items</div>
          <div className="font-semibold">{session.items.length}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Piezas / herrajes</div>
          <div className="font-semibold">{totalPieces} / {totalHardware}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Total</div>
          <div className="font-semibold tabular-nums">UYU {fmtUYU(grand)}</div>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Pedido progress
// ---------------------------------------------------------------------------

function moneyLabel(value: number | null | undefined) {
  if (!value || value <= 0) return "";
  return `UYU ${fmtUYU(value)}`;
}

function isRequestComplete(session: Session) {
  return Boolean(
    session.client_details_confirmed &&
      session.client_name.trim() &&
      session.client_phone.trim() &&
      session.order_summary.trim(),
  );
}

function OrderPaperPanel({ session }: { session: Session }) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (payload: Parameters<typeof patchSession>[1]) =>
      patchSession(session.id, payload),
    onSuccess: (newSession) => {
      queryClient.setQueryData(qk.session(session.id), newSession);
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
  const [clientName, setClientName] = useState(session.client_name);
  const [clientPhone, setClientPhone] = useState(session.client_phone);
  const [orderSummary, setOrderSummary] = useState(session.order_summary);

  const draftComplete = Boolean(
    clientName.trim() &&
      clientPhone.trim() &&
      orderSummary.trim(),
  );

  const confirmDetails = () => {
    if (!draftComplete) return;
    mutation.mutate({
      client_name: clientName,
      client_phone: clientPhone,
      order_summary: orderSummary,
      client_details_confirmed: true,
    });
  };

  const editDetails = () => {
    mutation.mutate({ client_details_confirmed: false });
  };

  const saveText = (
    field: "client_name" | "client_phone" | "order_summary" | "payment_notes",
    value: string,
    restore: (value: string) => void,
  ) => {
    const normalized = value.trim();
    if (!normalized) {
      restore(session[field]);
      return;
    }
    if (normalized && normalized !== session[field]) {
      mutation.mutate({ [field]: normalized });
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
        <div className="space-y-2">
          <CardTitle className="text-xs uppercase text-muted-foreground">
            Datos del cliente y solicitud
          </CardTitle>
          <Badge variant="secondary" className="rounded px-2 py-0.5 text-[10px]">
            {session.client_details_confirmed ? "Datos guardados" : "Pendiente de confirmar"}
          </Badge>
        </div>
        {session.client_details_confirmed ? (
          <div className="flex items-center gap-2">
            {session.approval_status !== "approved" ? (
              <Button type="button" variant="outline" size="sm" disabled={mutation.isPending} onClick={editDetails}>
                Editar datos
              </Button>
            ) : null}
            <div
              className="flex size-9 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"
              aria-label="Datos del cliente guardados"
              title="Datos guardados"
            >
              <Check />
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="icon"
            aria-label="Confirmar y guardar datos del cliente"
            title="Confirmar y guardar datos"
            disabled={!draftComplete || mutation.isPending}
            onClick={confirmDetails}
            className="rounded-full"
          >
            <Check />
          </Button>
        )}
      </CardHeader>
      {!session.client_details_confirmed && !draftComplete && (
        <div className="px-4 pb-3 text-xs text-amber-700">
          Complete los datos del cliente y del pedido para guardar la solicitud.
        </div>
      )}
      <CardContent className="grid gap-3 text-sm md:grid-cols-2">
        <Label className="space-y-1 text-xs">
          Cliente *
          <Input
            required
            disabled={session.client_details_confirmed}
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            onBlur={() => saveText("client_name", clientName, setClientName)}
            placeholder="Nombre del cliente"
          />
        </Label>
        <Label className="space-y-1 text-xs">
          Telefono *
          <Input
            required
            disabled={session.client_details_confirmed}
            value={clientPhone}
            onChange={(e) => setClientPhone(e.target.value)}
            onBlur={() => saveText("client_phone", clientPhone, setClientPhone)}
            placeholder="Telefono"
          />
        </Label>
        <Label className="space-y-1 text-xs md:col-span-2">
          Pedido segun papel *
          <Input
            required
            disabled={session.client_details_confirmed}
            value={orderSummary}
            onChange={(e) => setOrderSummary(e.target.value)}
            onBlur={() => saveText("order_summary", orderSummary, setOrderSummary)}
            placeholder="Resumen del pedido"
          />
        </Label>
        {mutation.error ? (
          <p className="text-xs text-destructive md:col-span-2" role="alert">
            {mutation.error.message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ApprovedQuoteEditor({
  session,
  approvalKey,
  calculatedAmount,
  defaultQuantity,
  isAdmin,
  canManageProducts,
}: {
  session: Session;
  approvalKey: string;
  calculatedAmount: number;
  defaultQuantity: number;
  isAdmin: boolean;
  canManageProducts: boolean;
}) {
  const queryClient = useQueryClient();
  const approvedAmount = session.approved_quote_amounts[approvalKey];
  const approvedUsd = session.approved_quote_usd[approvalKey];
  const nominalAmount = approvedUsd?.amount ?? approvedAmount;
  const savedRate = approvedUsd?.rate;
  const approvedMode = approvedTaxMode(session, approvalKey);
  const approvedPriceMode = session.approved_quote_price_modes[approvalKey] ?? "total";
  const approvedQuantity = session.approved_quote_quantities[approvalKey] ?? defaultQuantity;
  const approvedNote = session.approved_quote_notes[approvalKey] ?? "";
  const approvedDelivery = session.approved_quote_delivery_terms[approvalKey] ?? "";
  const clientConfirmed = session.confirmed_quote_keys.includes(approvalKey);
  const [amount, setAmount] = useState(nominalAmount != null ? String(nominalAmount) : "");
  const [currency, setCurrency] = useState<"UYU" | "USD">(savedRate != null ? "USD" : "UYU");
  const [rate, setRate] = useState(savedRate != null ? String(savedRate) : "");
  const [taxMode, setTaxMode] = useState<"plus" | "included">(approvedMode);
  const [priceMode, setPriceMode] = useState<"unit" | "total">(approvedPriceMode);
  const [quantity, setQuantity] = useState(String(approvedQuantity));
  const [note, setNote] = useState(approvedNote);
  const [delivery, setDelivery] = useState(approvedDelivery);
  useEffect(() => {
    setAmount(nominalAmount != null ? String(nominalAmount) : "");
    setCurrency(savedRate != null ? "USD" : "UYU");
    setRate(savedRate != null ? String(savedRate) : "");
    setTaxMode(approvedMode);
    setPriceMode(approvedPriceMode);
    setQuantity(String(approvedQuantity));
    setNote(approvedNote);
    setDelivery(approvedDelivery);
  }, [nominalAmount, savedRate, approvedMode, approvedNote, approvedDelivery, approvedPriceMode, approvedQuantity, approvalKey, session.id]);
  const parsed = Math.round(Number(amount.replace(",", ".")) * 100) / 100;
  const parsedRate = Number(rate.replace(",", "."));
  const parsedQuantity = Number(quantity.replace(",", "."));
  const pesos = currency === "USD" ? Math.round(parsed * parsedRate * 100) / 100 : parsed;
  const canSave = Number.isFinite(parsed) && parsed > 0 && Number.isFinite(pesos) && pesos > 0 &&
    Number.isFinite(parsedQuantity) && parsedQuantity > 0 && (currency === "UYU" || parsedRate > 0);
  const mutation = useMutation({
    mutationFn: () => {
      const usd = { ...session.approved_quote_usd };
      if (currency === "USD") usd[approvalKey] = { amount: parsed, rate: parsedRate };
      else delete usd[approvalKey];
      return patchSession(session.id, {
        approved_quote_amounts: { ...session.approved_quote_amounts, [approvalKey]: pesos },
        approved_quote_usd: usd,
        approved_quote_tax_modes: { ...session.approved_quote_tax_modes, [approvalKey]: taxMode },
        approved_quote_price_modes: { ...session.approved_quote_price_modes, [approvalKey]: priceMode },
        approved_quote_quantities: { ...session.approved_quote_quantities, [approvalKey]: parsedQuantity },
        approved_quote_notes: { ...session.approved_quote_notes, [approvalKey]: note.trim() },
        approved_quote_delivery_terms: { ...session.approved_quote_delivery_terms, [approvalKey]: delivery.trim() },
      });
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(qk.session(session.id), updated);
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
  const confirmationMutation = useMutation({
    mutationFn: (confirmed: boolean) => patchSession(session.id, {
      confirmed_quote_keys: confirmed
        ? [...new Set([...session.confirmed_quote_keys, approvalKey])]
        : session.confirmed_quote_keys.filter((key) => key !== approvalKey),
    }),
    onSuccess: (updated) => {
      queryClient.setQueryData(qk.session(session.id), updated);
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
  const removal = useMutation({
    mutationFn: () => deleteItem({ sessionId: session.id, itemCode: approvalKey.replace(/^item:/, "") }),
    onSuccess: (updated) => {
      queryClient.setQueryData(qk.session(session.id), updated);
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  return (
    <div className={`relative mt-3 rounded-md border p-3 ${approvedAmount ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
      {canManageProducts && !session.order_number && !session.deposit_amount && !session.delivered ? (
        <Button type="button" variant="ghost" size="icon" className="absolute right-2 top-2 text-destructive"
          aria-label="Quitar artículo" title="Quitar artículo" disabled={removal.isPending || mutation.isPending}
          onClick={() => {
            const detail = session.client_sent ? " La cotización volverá a quedar sin enviar." : "";
            if (window.confirm(`¿Quitar este artículo de la cotización?${detail}`)) removal.mutate();
          }}>
          <X className="size-4" />
        </Button>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="pr-10">
          <div className="text-[10px] font-semibold uppercase text-muted-foreground">Precio definitivo avalado</div>
          <div className="font-bold tabular-nums">{nominalAmount ? `${approvedUsd ? "USD" : "UYU"} ${fmtUYU(nominalAmount)} ${approvedPriceMode === "unit" ? `unitarios × ${fmtDim(approvedQuantity)}` : "total"} ${approvedTaxLabel(session, approvalKey)}` : "Pendiente de administracion"}</div>
          {approvedUsd && approvedAmount ? <div className="text-xs text-muted-foreground">Equivalente para el flujo: UYU {fmtUYU(approvedAmount)}</div> : null}
          <div className="text-[10px] text-muted-foreground">{calculatedAmount > 0 ? `Cotizador: UYU ${fmtUYU(calculatedAmount)}` : "El cotizador no pudo calcularlo: cargá el importe manualmente."}</div>
          {approvedNote ? <div className="mt-1 text-xs text-foreground">Aclaración: {approvedNote}</div> : null}
          {approvedDelivery ? <div className="mt-1 text-xs text-foreground">Plazo de entrega: {approvedDelivery}</div> : null}
        </div>
        {isAdmin ? (
          <div className="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3">
            <div role="group" aria-label="Moneda del importe avalado" className="col-span-full flex gap-2">
              {(["UYU", "USD"] as const).map((option) => (
                <Button key={option} type="button" size="sm" variant={option === currency ? "default" : "outline"}
                  aria-pressed={option === currency} disabled={mutation.isPending}
                  onClick={() => {
                    if (option === currency) return;
                    setCurrency(option);
                    setAmount((option === "USD") === (savedRate != null) && nominalAmount != null ? String(nominalAmount) : "");
                  }}>{option === "UYU" ? "$ (UYU)" : "USD"}</Button>
              ))}
            </div>
            <Label className="col-span-full grid min-w-0 gap-1.5 text-xs">
              Importe avalado ({currency})
              <Input type="text" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="Precio definitivo" className="h-11 w-full text-lg font-semibold tabular-nums md:text-lg" />
              {amount.trim() && Number.isFinite(parsed) && parsed > 0 ? (
                <span className="break-words text-base font-semibold tabular-nums">{currency} {fmtUYU(parsed)}</span>
              ) : null}
            </Label>
            {currency === "USD" ? (
              <Label className="col-span-full grid min-w-0 gap-1.5 text-xs">
                Tipo de cambio (pesos por USD)
                <Input inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} placeholder="Ingresá el tipo de cambio acordado" />
                {canSave ? <span className="text-muted-foreground">Equivalente para señas y pagos: UYU {fmtUYU(pesos)}</span> : null}
              </Label>
            ) : null}
            <Label className="grid min-w-0 gap-1.5 text-xs">
              Tipo de precio
              <Select value={priceMode} onValueChange={(value) => setPriceMode(value as "unit" | "total")}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="unit">Unitario</SelectItem>
                  <SelectItem value="total">Total</SelectItem>
                </SelectContent>
              </Select>
            </Label>
            <Label className="grid min-w-0 gap-1.5 text-xs">
              Cantidad
              <Input type="number" min="0.01" step="0.01" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
            </Label>
            <Label className="grid min-w-0 gap-1.5 text-xs">
              Tratamiento de IVA
              <Select value={taxMode} onValueChange={(value) => setTaxMode(value as "plus" | "included")}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="plus">+ IVA</SelectItem>
                  <SelectItem value="included">IVA incluido</SelectItem>
                </SelectContent>
              </Select>
            </Label>
            <Label className="col-span-full grid min-w-0 gap-1.5 text-xs">
              Aclaraciones para la cotización
              <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Ej: realizado en esta medida porque la solicitada no está disponible" rows={2} />
            </Label>
            <Label className="col-span-full grid min-w-0 gap-1.5 text-xs">
              Plazo de entrega
              <Input value={delivery} onChange={(event) => setDelivery(event.target.value)} maxLength={500} placeholder="Ej: 15 días hábiles desde la seña" />
            </Label>
            <Button type="button" size="sm" className="self-end" disabled={!canSave || mutation.isPending || removal.isPending} onClick={() => mutation.mutate()}>
              {mutation.isPending ? "Guardando..." : "Avalar"}
            </Button>
          </div>
        ) : null}
      </div>
      <label
        className={`mt-3 flex items-center gap-3 rounded-md border p-3 ${
          approvedAmount ? "cursor-pointer bg-background" : "cursor-not-allowed bg-muted/40 opacity-70"
        }`}
      >
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-emerald-600"
          checked={clientConfirmed}
          disabled={!approvedAmount || !session.client_sent || confirmationMutation.isPending}
          onChange={(event) => confirmationMutation.mutate(event.target.checked)}
        />
        <span>
          <span className="block text-sm font-semibold">El cliente confirmó este producto</span>
          <span className="block text-xs text-muted-foreground">
            {!session.client_sent
              ? "La cotización debe marcarse como enviada antes de registrar la aceptación del cliente."
              : approvedAmount
              ? clientConfirmed
                ? "Este producto integra el pedido y se toma para calcular la seña mínima."
                : "El personal debe marcar esta casilla solamente si el cliente acepta este producto."
              : "Administración debe avalar primero el precio definitivo de este producto."}
          </span>
        </span>
      </label>
      {mutation.error ? <div className="mt-2 text-xs text-destructive">{mutation.error.message}</div> : null}
      {confirmationMutation.error ? <div className="mt-2 text-xs text-destructive">{confirmationMutation.error.message}</div> : null}
      {removal.error ? <div role="alert" className="mt-2 text-xs text-destructive">{removal.error.message}</div> : null}
    </div>
  );
}

function depositProgressLabel(deposit: number | null | undefined, total: number) {
  if (!deposit || deposit <= 0) return "";
  const pct = total > 0 ? ` (${Math.round((deposit / total) * 100)}%)` : "";
  const totalLabel = total > 0 ? ` / UYU ${fmtUYU(total)}` : "";
  return `UYU ${fmtUYU(deposit)}${totalLabel}${pct}`;
}

function OrderProgress({ session, grand }: { session: Session; grand: number }) {
  const acceptedTotal = session.confirmed_quote_keys.reduce(
    (sum, key) => sum + approvedGrossAmount(session, key),
    0,
  );
  const steps = [
    { key: "requested", label: "Solicitada", done: isRequestComplete(session) },
    {
      key: "approved",
      label: "Aprobada",
      done: session.approval_status === "approved",
    },
    {
      key: "sent",
      label: "Enviada",
      done: session.client_sent,
    },
    ...(session.brand_id !== "casa" || session.client_accepted === "no" ? [{
      key: "accepted",
      label: "Aceptada",
      done: session.client_accepted === "yes",
      rejected: session.client_accepted === "no",
    }] : []),
    {
      key: "deposit",
      label: "Seña",
      done: session.client_accepted === "yes" && !!session.deposit_amount,
      detail: depositProgressLabel(session.deposit_amount, acceptedTotal),
    },
    {
      key: "order",
      label: "Orden",
      done: session.client_accepted === "yes" && !!session.deposit_amount && !!session.order_number,
      detail: session.order_number,
    },
    {
      key: "ready",
      label: "Lista",
      done: session.ready_to_deliver,
    },
    {
      key: "paid",
      label: "Entregada y cobrada",
      done: session.delivered && session.final_payment_amount !== null,
      detail: session.final_payment_amount !== null ? `UYU ${fmtUYU(session.final_payment_amount)}` : moneyLabel(grand),
    },
  ];
  const completedCount = steps.filter((step) => step.done).length;
  const progress =
    steps.length > 1 ? ((completedCount - 1) / (steps.length - 1)) * 100 : 0;
  const currentStep =
    [...steps].reverse().find((step) => step.done || step.rejected) ?? steps[0];
  const currentStepLabel = isRequestComplete(session) ? currentStep.label : "Solicitud incompleta";

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row items-center justify-between space-y-0 px-4 py-3">
        <CardTitle className="text-[11px] uppercase text-muted-foreground">
          Avance del pedido
        </CardTitle>
        <Badge
          variant="secondary"
          className={`rounded px-2 py-0.5 text-[10px] ${
            currentStep.rejected ? "bg-red-100 text-red-700" : "bg-emerald-50 text-emerald-700"
          }`}
        >
          {currentStep.rejected ? "No aceptada" : currentStepLabel}
        </Badge>
      </CardHeader>
      <CardContent className="px-4 pb-4 pt-1">
        <div className="relative px-1">
          <div className="absolute left-4 right-4 top-3 h-0.5 rounded bg-muted" />
          <div
            className="absolute left-4 top-3 h-0.5 rounded bg-emerald-500 transition-all"
            style={{
              width: `calc((100% - 2rem) * ${Math.max(0, Math.min(progress, 100)) / 100})`,
            }}
          />
          <div className="relative grid grid-cols-8 gap-2">
            {steps.map((step, index) => {
              const state = step.rejected ? "rejected" : step.done ? "done" : "pending";
              return (
                <div key={step.key} className="flex min-w-0 flex-col items-center gap-1.5">
                  <div
                    className={`flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-semibold transition-colors ${
                      state === "done"
                        ? "border-emerald-500 bg-emerald-500 text-white"
                        : state === "rejected"
                          ? "border-red-500 bg-red-500 text-white"
                          : "border-muted-foreground/30 bg-background text-muted-foreground"
                    }`}
                    title={step.label}
                  >
                    {state === "done" ? <Check className="h-3.5 w-3.5" /> : index + 1}
                  </div>
                  <div className="w-full truncate text-center text-[9px] font-medium leading-tight">
                    {step.label}
                  </div>
                  <div className="h-3 w-full truncate text-center text-[8px] text-muted-foreground">
                    {step.detail}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {session.client_accepted === "no" && (
          <div className="mt-3 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">
            El cliente no acepto esta cotizacion.
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Globals (editable color / payment / destination)
// ---------------------------------------------------------------------------

function GlobalsPanel({ session }: { session: Session }) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (payload: Parameters<typeof patchSession>[1]) =>
      patchSession(session.id, payload),
    onSuccess: (newSession) => {
      queryClient.setQueryData(qk.session(session.id), newSession);
    },
  });

  // Track local input state so we only PATCH on blur (avoids per-keystroke
  // round-trips to a 1-2s subprocess).
  const [color, setColor] = useState(session.color_default);
  const [payment, setPayment] = useState(
    session.payment_days != null ? String(session.payment_days) : "",
  );
  const [destination, setDestination] = useState(session.destination);
  const [services, setServices] = useState(session.additional_services);

  useEffect(() => {
    setColor(session.color_default);
    setPayment(session.payment_days != null ? String(session.payment_days) : "");
    setDestination(session.destination);
    setServices(session.additional_services);
  }, [
    session.id,
    session.color_default,
    session.payment_days,
    session.destination,
    session.additional_services,
  ]);

  const colorOptions = session.general_specs?.colors ?? [];

  function commitColor() {
    if (color !== session.color_default) mutation.mutate({ color_default: color });
  }
  function commitPayment() {
    const n = payment.trim() === "" ? null : Number(payment);
    if (n !== session.payment_days) mutation.mutate({ payment_days: n });
  }
  function commitDestination() {
    if (destination !== session.destination)
      mutation.mutate({ destination });
  }
  function toggleService(key: keyof Session["additional_services"]) {
    const next = { ...services, [key]: !services[key] };
    setServices(next);
    mutation.mutate({ additional_services: next });
  }

  const serviceOptions: Array<{
    key: keyof Session["additional_services"];
    label: string;
  }> = [
    { key: "rectification", label: "Rectificación de medidas" },
    { key: "installation", label: "Colocación" },
    { key: "painting", label: "Pintura" },
    { key: "varnishing", label: "Barniz" },
    { key: "polishing", label: "Lustre" },
    { key: "lacquering", label: "Laqueado" },
  ];

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-xs uppercase text-muted-foreground">
          Globales
        </CardTitle>
        {mutation.isPending && (
          <span className="text-xs text-muted-foreground">guardando…</span>
        )}
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="color">Color por defecto</Label>
            <Input
              id="color"
              list={`colors-${session.id}`}
              value={color}
              onChange={(e) => setColor(e.target.value)}
              onBlur={commitColor}
              onKeyDown={(e) =>
                e.key === "Enter" && (e.target as HTMLInputElement).blur()
              }
              placeholder="—"
            />
            <datalist id={`colors-${session.id}`}>
              {colorOptions.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="payment">Días de pago</Label>
            <Input
              id="payment"
              type="number"
              min={0}
              value={payment}
              onChange={(e) => setPayment(e.target.value)}
              onBlur={commitPayment}
              onKeyDown={(e) =>
                e.key === "Enter" && (e.target as HTMLInputElement).blur()
              }
              placeholder="—"
              className="tabular-nums"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="destination">Destino</Label>
            <Input
              id="destination"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              onBlur={commitDestination}
              onKeyDown={(e) =>
                e.key === "Enter" && (e.target as HTMLInputElement).blur()
              }
              placeholder="—"
            />
          </div>
        </div>
        <div className="mt-4 space-y-2">
          <Label>Servicios adicionales</Label>
          <div className="grid grid-cols-2 gap-2">
            {serviceOptions.map((service) => {
              const active = !!services?.[service.key];
              return (
                <Button
                  key={service.key}
                  type="button"
                  variant={active ? "default" : "outline"}
                  className="justify-start gap-2"
                  onClick={() => toggleService(service.key)}
                >
                  {active && <Check className="h-4 w-4" />}
                  <span className="truncate">{service.label}</span>
                </Button>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Pending (missing data that blocks a clean quote)
// ---------------------------------------------------------------------------

function PendingPanel({ session }: { session: Session }) {
  const missingHw = Array.from(
    new Set(
      session.items.flatMap((it) => it.last_quote?.pending_hardware_codes ?? []),
    ),
  );
  const itemsNoBoard = session.items.filter((it) => {
    const total = it.last_quote?.total_with_hardware ?? 0;
    const notes = it.last_quote?.notes ?? "";
    return total === 0 && notes.includes("No se encontró placa");
  });
  const catalogErrors = session.items.filter((it) => {
    const total = it.last_quote?.total_with_hardware ?? 0;
    const notes = it.last_quote?.notes ?? "";
    return total === 0 && notes.includes("No pude acceder al listado de precios Activa");
  });
  const noColor =
    !session.color_default && session.items.some((it) => !it.color);

  if (missingHw.length === 0 && itemsNoBoard.length === 0 && catalogErrors.length === 0 && !noColor) {
    return null;
  }

  return (
    <Card className="border-amber-300 bg-amber-50">
      <CardHeader className="pb-3">
        <CardTitle className="text-xs uppercase text-amber-800">
          ⚠ Pendientes
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {noColor && (
          <p className="text-sm text-amber-900">
            No hay color por defecto y algunos items no tienen color propio.
            Setealo arriba en &laquo;Globales&raquo;.
          </p>
        )}
        {missingHw.length > 0 && (
          <MissingHardwarePrices codes={missingHw} sessionId={session.id} />
        )}
        {catalogErrors.length > 0 && (
          <div className="text-sm text-amber-900">
            No pude acceder al listado Activa para {catalogErrors.length} item
            {catalogErrors.length === 1 ? "" : "s"}. Si el Google Sheet falla,
            el sistema usa la última copia local disponible.
          </div>
        )}
        {itemsNoBoard.length > 0 && (
          <ItemsBoardPicker items={itemsNoBoard} sessionId={session.id} />
        )}
      </CardContent>
    </Card>
  );
}

function MissingHardwarePrices({
  codes,
  sessionId,
}: {
  codes: string[];
  sessionId: string;
}) {
  return (
    <div>
      <div className="text-sm font-semibold text-amber-900 mb-2">
        Precios de herrajes faltantes ({codes.length})
      </div>
      <div className="space-y-1.5">
        {codes.map((code) => (
          <HardwarePriceRow key={code} code={code} sessionId={sessionId} />
        ))}
      </div>
    </div>
  );
}

function HardwarePriceRow({
  code,
  sessionId,
}: {
  code: string;
  sessionId: string;
}) {
  const queryClient = useQueryClient();
  const form = useForm<HardwarePriceValues>({
    resolver: zodResolver(HardwarePriceSchema),
    defaultValues: { code, price: "" },
  });

  const mutation = useMutation({
    mutationFn: async (values: HardwarePriceValues) => {
      await setHardwarePrice({ code: values.code, price: Number(values.price) });
      // Trigger a session-wide recalc so the new price reflects in totals.
      // Empty PATCH body — handler always recalculates.
      return patchSession(sessionId, {});
    },
    onSuccess: (newSession) => {
      queryClient.setQueryData(qk.session(sessionId), newSession);
      form.reset({ code, price: "" });
    },
  });

  return (
    <form
      className="flex items-center gap-2 text-sm"
      onSubmit={form.handleSubmit((v) => mutation.mutate(v))}
    >
      <span className="font-mono text-xs flex-1 truncate" title={code}>
        {code}
      </span>
      <span className="text-xs text-amber-800">UYU</span>
      <Input
        type="number"
        min={0}
        step="0.01"
        placeholder="0.00"
        className="h-8 w-24 tabular-nums bg-card"
        disabled={mutation.isPending}
        {...form.register("price")}
      />
      <Button
        type="submit"
        size="sm"
        className="h-8 bg-amber-600 hover:bg-amber-700"
        disabled={mutation.isPending || !form.watch("price")?.trim()}
      >
        {mutation.isPending ? "…" : "Guardar"}
      </Button>
    </form>
  );
}

function ItemsBoardPicker({
  items,
  sessionId,
}: {
  items: QuotationItem[];
  sessionId: string;
}) {
  const boards = useQuery({ queryKey: qk.boards, queryFn: listBoards });
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: setItemPlaca,
    onSuccess: (newSession) =>
      queryClient.setQueryData(qk.session(sessionId), newSession),
  });

  return (
    <div>
      <div className="text-sm font-semibold text-amber-900 mb-1">
        Items sin placa que coincida ({items.length})
      </div>
      <p className="text-xs text-amber-800 mb-2">
        El catálogo Activa no matcheó automáticamente. Elegí la placa adecuada
        (queda fija para ese item).
      </p>
      <div className="space-y-3">
        {items.map((it) => (
          <div
            key={it.code}
            className="bg-card border border-amber-200 rounded p-2 space-y-1.5"
          >
            <div className="text-sm font-semibold flex items-center gap-2">
              <span className="font-mono">{it.code}</span>
              <span className="text-foreground/80 truncate">{it.name}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              IA propuso: {it.material} {it.thickness_mm}mm
            </div>
            <Select
              value={it.placa_sku ?? ""}
              onValueChange={(sku) =>
                mutation.mutate({
                  sessionId,
                  itemCode: it.code,
                  placaSku: sku || null,
                })
              }
              disabled={mutation.isPending || boards.isLoading}
            >
              <SelectTrigger className="bg-card">
                <SelectValue
                  placeholder={
                    boards.isLoading ? "Cargando placas…" : "— Elegí una placa —"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {boards.data?.map((b) => (
                  <SelectItem key={b.sku} value={b.sku}>
                    {b.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Items (expandable cards — edit pieces, hardware, fields inline)
// ---------------------------------------------------------------------------

function ItemsList({
  session,
  defaultOpen = false,
  isAdmin,
  canManageProducts,
}: {
  session: Session;
  defaultOpen?: boolean;
  isAdmin: boolean;
  canManageProducts: boolean;
}) {
  return (
    <section>
      <div className="text-xs uppercase font-semibold text-muted-foreground mb-2">
        Items ({session.items.length})
      </div>
      <div className="space-y-2">
        {session.items.map((it) => (
          <div key={it.code} className="space-y-2">
            <ItemCard item={it} sessionId={session.id} defaultOpen={defaultOpen} />
            <ApprovedQuoteEditor
              session={session}
              approvalKey={itemApprovalKey(it)}
              calculatedAmount={(it.last_quote?.total_with_hardware ?? it.last_quote?.total ?? 0) * it.quantity}
              defaultQuantity={it.quantity}
              isAdmin={isAdmin}
              canManageProducts={canManageProducts}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------

function Footer({ grand, session, isAdmin, focusSend, onSent }: {
  grand: number; session: Session; isAdmin: boolean; focusSend: boolean; onSent?: () => void;
}) {
  const queryClient = useQueryClient();
  const hasItems = session.items.length > 0;
  const hasMolduras = (session.moldura_quotes?.length ?? 0) > 0;
  const hasDefinitiveQuote = allProductsApproved(session);
  const definitiveTotal = approvedQuoteTotalLabel(session);
  const allOk =
    hasItems &&
    session.items.every((it) => {
      const total = it.last_quote?.total_with_hardware ?? 0;
      const pending = it.last_quote?.pending_hardware_codes?.length ?? 0;
      return total > 0 && pending === 0;
    });
  const [busy, setBusy] = useState<"excel" | "docx" | null>(null);
  const [copiedMessage, setCopiedMessage] = useState(false);
  const [attachedMessage, setAttachedMessage] = useState(false);
  const attachMutation = useMutation({
    mutationFn: (chatNote: string) => patchSession(session.id, { chat_note: chatNote }),
    onSuccess: (newSession) => {
      queryClient.setQueryData(qk.session(session.id), newSession);
      setAttachedMessage(true);
      window.setTimeout(() => setAttachedMessage(false), 1800);
    },
  });
  const approvalMutation = useMutation({
    mutationFn: () => patchSession(session.id, { approval_status: "approved" }),
    onSuccess: (newSession) => {
      queryClient.setQueryData(qk.session(session.id), newSession);
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
  const sentMutation = useMutation({
    mutationFn: () => patchSession(session.id, { client_sent: true }),
    onSuccess: (newSession) => {
      queryClient.setQueryData(qk.session(session.id), newSession);
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (newSession.client_sent) onSent?.();
    },
  });

  async function downloadExport(kind: "excel" | "docx") {
    if (busy) return;
    setBusy(kind);
    try {
      const exportKind = kind === "excel" && !hasItems && hasMolduras ? "molduras-excel" : kind;
      const res = await fetch(`/api/sessions/${session.id}/export/${exportKind}`, {
        method: "POST",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(`Error exportando: ${data.error || res.statusText}`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const prefix = exportKind === "molduras-excel" ? "molduras" : "cotizacion";
      a.download = `${prefix}-${session.id.slice(0, 8)}.${kind === "excel" ? "xlsx" : "docx"}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(null);
    }
  }

  async function copyClientMessage() {
    const message = buildClientMessage(session, grand);
    try {
      await navigator.clipboard.writeText(message);
      setCopiedMessage(true);
      window.setTimeout(() => setCopiedMessage(false), 1800);
    } catch {
      window.prompt("Copiar mensaje para cliente", message);
    }
  }

  function attachQuoteToChat() {
    const message = buildClientMessage(session, grand);
    attachMutation.mutate(`Cotizacion actualizada desde el panel:\n\n${message}`);
  }

  return (
    <>
      <Separator />
      <section className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <div className="text-xs uppercase font-semibold text-muted-foreground">
            {hasDefinitiveQuote ? "Total definitivo avalado" : "Total estimado"}
          </div>
          <div className="text-2xl font-bold tabular-nums">
            {hasDefinitiveQuote ? definitiveTotal : `UYU ${fmtUYU(grand)}`}
          </div>
          {hasDefinitiveQuote ? <div className="text-xs text-muted-foreground">Calculo tecnico: UYU {fmtUYU(grand)}</div> : null}
          {!allOk && hasItems && (
            <div className="text-xs text-amber-700 mt-1">
              Resolvé los pendientes para exportar limpio.
            </div>
          )}
          {!hasDefinitiveQuote && (hasItems || hasMolduras) ? (
            <div className="text-xs text-amber-700 mt-1">Falta avalar el precio definitivo de uno o mas productos.</div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {isAdmin && session.approval_status !== "approved" ? (
            <Button
              onClick={() => approvalMutation.mutate()}
              disabled={!hasDefinitiveQuote || !isRequestComplete(session) || approvalMutation.isPending}
            >
              <Check className="h-4 w-4 mr-1" />
              {approvalMutation.isPending ? "Aprobando…" : "Aprobar cotización"}
            </Button>
          ) : null}
          {!focusSend && session.approval_status === "approved" && !session.client_sent ? (
            <Button onClick={() => sentMutation.mutate()} disabled={sentMutation.isPending}>
              <MessageSquareText className="h-4 w-4 mr-1" />
              {sentMutation.isPending ? "Guardando…" : "Marcar enviada al cliente"}
            </Button>
          ) : null}
          <Button
            variant="outline"
            onClick={attachQuoteToChat}
            disabled={attachMutation.isPending || !hasDefinitiveQuote || (!hasItems && !hasMolduras)}
          >
            <Check className="h-4 w-4 mr-1" />
            {attachedMessage ? "Enviado" : "Enviar al chat"}
          </Button>
          <Button
            variant="outline"
            onClick={copyClientMessage}
            disabled={!hasDefinitiveQuote || (!hasItems && !hasMolduras)}
          >
            <MessageSquareText className="h-4 w-4 mr-1" />
            {copiedMessage ? "Copiado" : "Mensaje cliente"}
          </Button>
          <Button
            variant={allOk ? "default" : "outline"}
            onClick={() => downloadExport("excel")}
            disabled={busy !== null || (!hasItems && !hasMolduras)}
          >
            <FileSpreadsheet className="h-4 w-4 mr-1" />
            {busy === "excel" ? "Generando…" : "Excel"}
          </Button>
          <Button
            variant={allOk ? "default" : "outline"}
            onClick={() => downloadExport("docx")}
            disabled={busy !== null || !hasItems}
          >
            <FileText className="h-4 w-4 mr-1" />
            {busy === "docx" ? "Generando…" : "Word"}
          </Button>
        </div>
      </section>
      {approvalMutation.error ? <div className="text-xs text-destructive">{approvalMutation.error.message}</div> : null}
      {sentMutation.error ? <div className="text-xs text-destructive">{sentMutation.error.message}</div> : null}
    </>
  );
}
