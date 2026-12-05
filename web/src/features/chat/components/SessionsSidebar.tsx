"use client";

import { useEffect, useState } from "react";
import { useQueryState } from "nuqs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { es } from "date-fns/locale";
import { Folder, Plus, Search, X } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useBrandEnvironment } from "@/components/BrandEnvironmentProvider";
import { createSession, listPendingSessions, searchSessions, listSessionArchive, listSessions, patchSession, qk } from "../api";
import type { SessionRow } from "../schemas";
import { MemoryPanel } from "./MemoryPanel";
import { usePendingSessions } from "../usePendingSessions";
import { PricingStatus } from "./PricingStatus";

interface SessionsSidebarProps {
  activeId: string | null;
  onSelect: (id: string) => void;
  origin: "casa" | "pirone";
  onOriginChange: (origin: "casa" | "pirone") => void;
}

const MONTH_NAMES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Setiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

const sentDateFormat = new Intl.DateTimeFormat("es-UY", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Montevideo",
});

function sentSummary(s: SessionRow) {
  const timestamp = s.client_sent_at ? Date.parse(s.client_sent_at) : NaN;
  const actor = s.client_sent_by ? ` por ${s.client_sent_by}` : "";
  return Number.isFinite(timestamp)
    ? `Envío registrado${actor} · ${sentDateFormat.format(timestamp)}`
    : "Envío registrado · fecha no disponible";
}

function monthLabel(year: number, month: number) {
  return `${MONTH_NAMES[month - 1] ?? `Mes ${month}`} ${year}`;
}

function formatMoney(value: number | null | undefined) {
  if (!value || value <= 0) return "";
  return `UYU ${value.toLocaleString("es-UY")}`;
}

function depositSummary(s: SessionRow) {
  if (!s.deposit_amount) return "";
  const deposit = formatMoney(s.deposit_amount);
  const total = formatMoney(s.total);
  const pct = s.total > 0 ? ` (${Math.round((s.deposit_amount / s.total) * 100)}%)` : "";
  return total ? `Seña ${deposit} / ${total}${pct}` : `Seña ${deposit}`;
}

function sessionLabel(s: SessionRow) {
  return s.factory_order && s.order_number ? `Orden ${s.order_number}` : s.title || s.folder;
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

function orderAge(s: SessionRow) {
  if (!s.order_number || !s.order_created_at) return "";
  return compactAge(s.order_created_at);
}

function isRequestComplete(s: SessionRow) {
  return Boolean(
    s.client_details_confirmed &&
      s.client_name.trim() &&
      s.client_phone.trim() &&
      s.order_summary.trim(),
  );
}

function confirmedTotal(s: SessionRow) {
  return s.confirmed_quote_keys.reduce((sum, key) => {
    const amount = s.approved_quote_amounts[key] ?? 0;
    const mode = s.approved_quote_tax_modes[key] ?? (key.startsWith("moldura:") ? "included" : "plus");
    const quantity = s.approved_quote_price_modes[key] === "unit" ? (s.approved_quote_quantities[key] ?? 1) : 1;
    const net = amount * quantity;
    return sum + (mode === "plus" ? Math.round(net * 1.22 * 100) / 100 : net);
  }, 0);
}

function allProductsApproved(s: SessionRow) {
  return s.product_keys.length > 0 && s.product_keys.every((key) => (s.approved_quote_amounts[key] ?? 0) > 0);
}

export function SessionsSidebar({ activeId, onSelect, origin, onOriginChange }: SessionsSidebarProps) {
  const queryClient = useQueryClient();
  const { brandId } = useBrandEnvironment();
  const [pendingParam, setPendingParam] = useQueryState("pending");
  const pricingOnly = pendingParam === "1";
  const [pendingLimit, setPendingLimit] = useState(50);
  const pending = usePendingSessions(brandId, pendingLimit);
  const pendingCount = pending.data?.pending_count;
  const originFilter = brandId === "pirone" ? origin : undefined;
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [searchLimit, setSearchLimit] = useState(50);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const [amountDrafts, setAmountDrafts] = useState<Record<string, string>>({});
  const [orderDrafts, setOrderDrafts] = useState<Record<string, string>>({});
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  const auth = useQuery({
    queryKey: ["auth", "me"],
    queryFn: async () => {
      const res = await fetch("/api/auth/me");
      if (!res.ok) return null;
      return (await res.json()).session as { area: string; user: string } | null;
    },
  });
  const isAdmin = auth.data?.area === "administracion";
  const showWorkflow = brandId === "casa" && (isAdmin || auth.data?.area === "personal");
  const unsentOnly = showWorkflow && pendingParam === "send";
  const waitingOnly = showWorkflow && pendingParam === "waiting";
  const ordersOnly = showWorkflow && pendingParam === "orders";
  const pendingOnly = pricingOnly || unsentOnly || waitingOnly || ordersOnly;
  const [unsentLimit, setUnsentLimit] = useState(50);
  const unsent = useQuery({
    queryKey: [...qk.sessions(brandId), "unsent", auth.data?.user, unsentLimit],
    queryFn: () => listPendingSessions(brandId, unsentLimit, "send"),
    enabled: showWorkflow,
    refetchInterval: 30_000,
  });
  const unsentCount = unsent.data?.pending_count;
  const [waitingLimit, setWaitingLimit] = useState(50);
  const waiting = useQuery({
    queryKey: [...qk.sessions(brandId), "waiting", auth.data?.user, waitingLimit],
    queryFn: () => listPendingSessions(brandId, waitingLimit, "waiting"),
    enabled: showWorkflow,
    refetchInterval: 30_000,
  });
  const [ordersLimit, setOrdersLimit] = useState(50);
  const orders = useQuery({
    queryKey: [...qk.sessions(brandId), "orders", auth.data?.user, ordersLimit],
    queryFn: () => listPendingSessions(brandId, ordersLimit, "orders"),
    enabled: showWorkflow,
    refetchInterval: 30_000,
  });
  const searching = !pendingOnly && Boolean(search.trim());
  const searchResults = useQuery({
    queryKey: [...qk.sessions(brandId), "search", debouncedSearch, searchLimit, originFilter],
    queryFn: () => searchSessions(brandId, debouncedSearch, searchLimit, originFilter),
    enabled: !pendingOnly && Boolean(debouncedSearch),
  });
  const waitingForSearch = searching && (search.trim() !== debouncedSearch || searchResults.isFetching);

  const sessions = useQuery({
    queryKey: [...qk.sessions(brandId), originFilter],
    queryFn: () => listSessions(brandId, originFilter),
  });
  const archive = useQuery({
    queryKey: [...qk.sessionArchive(2026, brandId), originFilter],
    queryFn: () => listSessionArchive(2026, brandId, originFilter),
  });
  const archiveMonths = (archive.data ?? []).filter(
    (m) => m.year !== currentYear || m.month !== currentMonth,
  );

  const createMutation = useMutation({
    mutationFn: () => createSession({ brandId }),
    onSuccess: (s) => {
      if (brandId === "pirone") onOriginChange("pirone");
      queryClient.invalidateQueries({ queryKey: qk.sessions(brandId) });
      queryClient.invalidateQueries({ queryKey: qk.sessionArchive(2026, brandId) });
      onSelect(s.id);
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, fields }: { id: string; fields: Parameters<typeof patchSession>[1] }) =>
      patchSession(id, fields),
    onSuccess: (s, { fields }) => {
      queryClient.invalidateQueries({ queryKey: qk.sessions(brandId) });
      queryClient.invalidateQueries({ queryKey: qk.sessionArchive(2026, brandId) });
      queryClient.setQueryData(qk.session(s.id), s);
      if (unsentOnly && fields.client_sent === true && s.client_sent) setPendingParam("waiting");
      if (waitingOnly && s.order_number && s.deposit_amount && ("order_number" in fields || "deposit_amount" in fields)) {
        onSelect(s.id);
        setPendingParam("orders");
      }
    },
  });

  function currentStep(s: SessionRow) {
    if (!isRequestComplete(s)) return "Completar solicitud";
    if (s.delivered && s.final_payment_amount !== null) return "Entregada y cobrada";
    if (s.ready_to_deliver) return "Entrega";
    if (s.client_accepted === "yes" && s.deposit_amount && !s.order_number) return "Nro. de orden";
    if (s.client_accepted === "yes" && s.deposit_amount) return "Produccion";
    if (s.client_accepted === "yes") return "Seña";
    if (s.client_accepted === "no") return "No aceptada";
    if (s.client_sent) return brandId === "casa" ? "Seña" : "Respuesta cliente";
    if (s.approval_status === "approved") return "Envio al cliente";
    return "Aprobacion interna";
  }

  function progressDots(s: SessionRow) {
    const steps = [
      isRequestComplete(s),
      s.approval_status === "approved",
      s.client_sent,
      ...(brandId === "casa" ? [] : [s.client_accepted === "yes"]),
      s.client_accepted === "yes" && !!s.deposit_amount,
      s.client_accepted === "yes" && !!s.deposit_amount && !!s.order_number,
      s.ready_to_deliver,
      s.delivered && s.final_payment_amount !== null,
    ];
    return (
      <div className="flex items-center gap-1" title={currentStep(s)}>
        {steps.map((done, index) => (
          <span
            key={index}
            className={`h-1.5 w-1.5 rounded-full ${
              done ? "bg-primary" : "bg-muted-foreground/25"
            }`}
          />
        ))}
      </div>
    );
  }

  function amountDraft(id: string, field: "deposit_amount" | "final_payment_amount", fallback: number | null) {
    const key = `${id}:${field}`;
    return amountDrafts[key] ?? (fallback ? String(fallback) : "");
  }

  function setAmountDraft(id: string, field: "deposit_amount" | "final_payment_amount", value: string) {
    const key = `${id}:${field}`;
    setAmountDrafts((prev) => ({ ...prev, [key]: value }));
  }

  function saveDeposit(s: SessionRow, value: string) {
    const parsed = Number(value.trim().replace(",", "."));
    const paperOrder = brandId === "casa";
    const orderNumber = orderDraft(s).trim();
    const directDeposit = paperOrder && s.client_accepted === "pending";
    if (!Number.isFinite(parsed) || parsed <= 0 || (paperOrder && !orderNumber) || (directDeposit && !s.client_sent)) return;
    statusMutation.mutate({
      id: s.id,
      fields: {
        deposit_amount: parsed,
        payment_status: "deposit",
        ...(paperOrder ? { order_number: orderNumber } : {}),
        ...(directDeposit ? {
          client_accepted: "yes",
          confirmed_quote_keys: s.confirmed_quote_keys.length > 0 ? s.confirmed_quote_keys : s.product_keys,
        } : {}),
      },
    });
  }

  function orderDraft(s: SessionRow) {
    return orderDrafts[s.id] ?? s.order_number ?? "";
  }

  function saveOrderNumber(s: SessionRow) {
    const value = orderDraft(s).trim();
    if (!value) return;
    statusMutation.mutate({ id: s.id, fields: { order_number: value } });
  }

  function progressControls(s: SessionRow) {
    const deposit = amountDraft(s.id, "deposit_amount", s.deposit_amount);
    const remaining = Math.round(Math.max(confirmedTotal(s) - (s.deposit_amount || 0), 0) * 100) / 100;
    const finalPayment = amountDraft(s.id, "final_payment_amount", s.final_payment_amount ?? remaining);
    const baseButton = "rounded border px-2 py-1 text-[10px] text-muted-foreground hover:bg-muted";
    const primaryButton = "rounded bg-primary px-2 py-1 text-[10px] text-primary-foreground";
    const dangerButton = "rounded border border-red-200 px-2 py-1 text-[10px] text-red-700 hover:bg-red-50";

    let control: React.ReactNode = null;
    if (s.approval_status !== "approved") {
      if (isRequestComplete(s) && allProductsApproved(s) && isAdmin && (brandId === "casa" || s.brand_id === "pirone")) {
        control = (
          <div className="flex gap-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                statusMutation.mutate({ id: s.id, fields: { approval_status: "approved" } });
              }}
              className={primaryButton}
            >
              Aprobar
            </button>
          </div>
        );
      }
    } else if (!s.client_sent && (brandId === "casa" || s.brand_id === "pirone")) {
      control = (
        <div className="flex gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              statusMutation.mutate({ id: s.id, fields: { client_sent: true } });
            }}
            className={primaryButton}
          >
            Marcar enviada
          </button>
        </div>
      );
    } else if (s.client_accepted === "pending" && brandId !== "casa") {
      if (s.brand_id === "pirone") {
        control = (
          <div className="flex gap-1">
            <button
              type="button"
              disabled={s.confirmed_quote_keys.length === 0}
              onClick={(e) => {
                e.stopPropagation();
                statusMutation.mutate({
                  id: s.id,
                  fields: {
                    client_accepted: "no",
                    confirmed_quote_keys: [],
                    deposit_amount: null,
                    payment_status: "none",
                    ready_to_deliver: false,
                    delivered: false,
                    final_payment_amount: null,
                    order_number: "",
                  },
                });
              }}
              className={dangerButton}
            >
              No
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                statusMutation.mutate({ id: s.id, fields: { client_accepted: "yes" } });
              }}
              className={`${primaryButton} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              Si
            </button>
          </div>
        );
      }
    } else if (s.client_accepted === "no" && (brandId === "casa" || s.brand_id === "pirone")) {
      control = (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            statusMutation.mutate({ id: s.id, fields: { client_accepted: "pending" } });
          }}
          className={baseButton}
        >
          Reabrir
        </button>
      );
    } else if ((s.client_accepted === "yes" || (brandId === "casa" && s.client_accepted === "pending" && s.client_sent)) && !s.deposit_amount && (brandId === "casa" || s.brand_id === "pirone")) {
      const paperOrder = brandId === "casa";
      const validAmount = Number(deposit.trim().replace(",", "."));
      control = (
        <div className={paperOrder ? "grid gap-1" : "flex items-center gap-1"}>
          <input
            value={deposit}
            onChange={(e) => setAmountDraft(s.id, "deposit_amount", e.target.value)}
            onClick={(e) => e.stopPropagation()}
            className="h-7 min-w-0 flex-1 rounded border bg-background px-2 text-xs"
            inputMode="decimal"
            placeholder="Importe de seña"
            aria-label="Importe de seña"
            title={brandId === "casa" && s.client_accepted === "pending" && s.confirmed_quote_keys.length === 0 ? "Se aplica a todos los productos. Para una seña parcial, seleccioná los productos en la cotización." : undefined}
          />
          {paperOrder && <input
            value={orderDraft(s)}
            onChange={(e) => setOrderDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))}
            onClick={(e) => e.stopPropagation()}
            className="h-7 min-w-0 rounded border bg-background px-2 text-xs"
            placeholder="N.º de orden en papel"
            aria-label="Número de orden en papel"
          />}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              saveDeposit(s, deposit);
            }}
            disabled={statusMutation.isPending || !Number.isFinite(validAmount) || validAmount <= 0 || (paperOrder && !orderDraft(s).trim())}
            className={`${primaryButton} disabled:opacity-50`}
          >
            {paperOrder ? "Guardar seña y orden" : "Guardar seña"}
          </button>
        </div>
      );
    } else if (!s.order_number && (brandId === "casa" || s.brand_id === "pirone")) {
      const value = orderDraft(s);
      control = (
        <div className="flex items-center gap-1">
          <input
            value={value}
            onChange={(e) => setOrderDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))}
            onClick={(e) => e.stopPropagation()}
            className="h-7 min-w-0 flex-1 rounded border bg-background px-2 text-xs"
            placeholder="Nro. de orden"
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              saveOrderNumber(s);
            }}
            className={primaryButton}
          >
            OK
          </button>
        </div>
      );
    } else if (!s.ready_to_deliver) {
      if (brandId === "pirone") {
        control = (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              statusMutation.mutate({ id: s.id, fields: { ready_to_deliver: true } });
            }}
            className={primaryButton}
          >
            Listo para entregar
          </button>
        );
      }
    } else if (!s.delivered && (brandId === "casa" || s.brand_id === "pirone")) {
      control = (
        <div className="flex items-center gap-1">
          <input
            value={finalPayment}
            onChange={(e) => setAmountDraft(s.id, "final_payment_amount", e.target.value)}
            onClick={(e) => e.stopPropagation()}
            className="h-7 min-w-0 flex-1 rounded border bg-background px-2 text-xs"
            inputMode="decimal"
            placeholder={remaining > 0 ? String(remaining) : "Saldo restante"}
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const parsed = Number(finalPayment);
              if (!Number.isFinite(parsed) || parsed < 0) return;
              statusMutation.mutate({ id: s.id, fields: { delivered: true, final_payment_amount: parsed, payment_status: "paid" } });
            }}
            className={primaryButton}
          >
            Entregar y cobrar
          </button>
        </div>
      );
    }

    return (
      <div className="mt-2 rounded border bg-background/60 p-2">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="truncate text-[10px] text-muted-foreground">
            Paso actual: {currentStep(s)}
          </span>
          {progressDots(s)}
        </div>
        {depositSummary(s) && (
          <div className="mb-1.5 truncate text-[10px] text-muted-foreground">
            {depositSummary(s)}
          </div>
        )}
        {s.order_number && (
          <div className="mb-1.5 truncate text-[10px] text-muted-foreground">
            Orden {s.order_number}{orderAge(s) ? ` · ${orderAge(s)}` : ""}
          </div>
        )}
        {control}
        {statusMutation.error && statusMutation.variables?.id === s.id && (
          <div className="mt-1.5 text-[10px] text-red-700">{statusMutation.error.message}</div>
        )}
      </div>
    );
  }

  return (
    <aside className="w-64 border-r bg-muted/30 flex flex-col">
      <div className="p-3 border-b">
        {brandId === "pirone" && (
          <div className="mb-3 grid gap-1" role="group" aria-label="Origen de las cotizaciones">
            {([ ["casa", "De La Casa Del Carpintero"], ["pirone", "Propias de Juan Pirone"] ] as const).map(([value, label]) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={value === "casa" || origin === value ? "default" : "outline"}
                className={value === "casa" ? "h-auto min-h-7 whitespace-normal bg-[oklch(0.55_0.16_148)] py-1.5 text-white hover:bg-[oklch(0.49_0.16_148)] focus-visible:border-[oklch(0.55_0.16_148)] focus-visible:ring-[oklch(0.55_0.16_148)]/40 aria-pressed:ring-2 aria-pressed:ring-[oklch(0.55_0.16_148)]/40" : undefined}
                aria-pressed={origin === value}
                onClick={() => { setPendingParam(null); onOriginChange(value); }}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
        <Button
          className="h-auto w-full whitespace-normal py-2"
          onClick={() => createMutation.mutate()}
          disabled={createMutation.isPending}
        >
          <Plus className="h-4 w-4 mr-1" />
          {brandId === "pirone" ? "Nueva cotización Juan Pirone" : isAdmin ? "Nueva cotizacion" : "Solicitar cotizacion"}
        </Button>
        {createMutation.error && <p className="mt-2 text-xs text-destructive" role="alert">{createMutation.error.message}</p>}
        <div className="mt-3 grid grid-cols-2 gap-1" role="group" aria-label="Vista de cotizaciones">
        <button type="button" aria-pressed={!pendingOnly} className={`min-h-10 rounded border px-2 text-xs font-semibold ${!pendingOnly ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`} onClick={() => { setPendingParam(null); setSearch(""); setDebouncedSearch(""); }}>Todas por mes</button>
        <button
          type="button"
          aria-pressed={pricingOnly}
          className={`flex min-h-10 w-full items-center justify-between gap-2 rounded border px-2 py-1 text-left text-xs font-semibold focus-visible:outline-2 focus-visible:outline-primary ${pricingOnly ? "border-red-300 bg-red-50 text-red-800" : "hover:bg-muted"}`}
          onClick={() => { setPendingParam("1"); setSearch(""); setDebouncedSearch(""); }}
        >
          <span>Falta cotizar</span>
          {pendingCount !== undefined && pendingCount > 0 && <span className="flex min-h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1.5 font-bold text-white">{pendingCount}</span>}
          {pendingCount === 0 && <span className="text-muted-foreground">0</span>}
        </button>
        {showWorkflow && <button
          type="button"
          aria-pressed={unsentOnly}
          className={`col-span-2 flex min-h-10 items-center justify-between gap-2 rounded border px-2 py-1 text-left text-xs font-semibold focus-visible:outline-2 focus-visible:outline-primary ${unsentOnly ? "border-red-300 bg-red-50 text-red-800" : "hover:bg-muted"}`}
          onClick={() => { setPendingParam("send"); setSearch(""); setDebouncedSearch(""); }}
        >
          <span>Falta enviar al cliente</span>
          {unsentCount !== undefined && unsentCount > 0 && <span className="flex min-h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1.5 font-bold text-white">{unsentCount}</span>}
          {unsentCount === 0 && <span className="text-muted-foreground">0</span>}
        </button>}
        {showWorkflow && <button
          type="button"
          aria-pressed={waitingOnly}
          className={`col-span-2 flex min-h-10 items-center justify-between gap-2 rounded border px-2 py-1 text-left text-xs font-semibold ${waitingOnly ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`}
          onClick={() => { setPendingParam("waiting"); setSearch(""); setDebouncedSearch(""); }}
        >
          <span>Esperando al cliente</span>
          {waiting.data && <span className="rounded-full bg-muted px-1.5 text-muted-foreground">{waiting.data.pending_count}</span>}
        </button>}
        {showWorkflow && <button
          type="button"
          aria-pressed={ordersOnly}
          className={`col-span-2 flex min-h-10 items-center justify-between gap-2 rounded border px-2 py-1 text-left text-xs font-semibold ${ordersOnly ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`}
          onClick={() => { setPendingParam("orders"); setSearch(""); setDebouncedSearch(""); }}
        >
          <span>Orden en curso</span>
          {orders.data && <span className="rounded-full bg-muted px-1.5 text-muted-foreground">{orders.data.pending_count}</span>}
        </button>}
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">{ordersOnly ? `${isAdmin ? "Órdenes del equipo" : "Tus órdenes"} con seña. Al entregarlas y cobrar el saldo, quedan en el historial.` : waitingOnly ? `${isAdmin ? "Cotizaciones del equipo" : "Tus cotizaciones"} enviadas sin seña durante los primeros 30 días. Después siguen en el historial.` : unsentOnly ? `${isAdmin ? "Pedidos del equipo" : "Tus pedidos"} con precio completo que aún no se marcaron como enviados.` : pricingOnly ? "Pedidos sin precio completo desde septiembre de 2026, sin licitaciones." : "Mes actual y archivo mensual. Cada pedido muestra su estado de precio."}</p>
        {pending.error && <button type="button" className="mt-1 text-xs text-destructive underline" onClick={() => pending.refetch()}>No se pudieron cargar los pendientes. Reintentar</button>}
        <div className="relative mt-3">
          <Search aria-hidden="true" className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
          <Input aria-label="Buscar cotizaciones por producto, madera, cliente o número" type="search" maxLength={200} value={search} onChange={(event) => { setPendingParam(null); setSearch(event.target.value); setSearchLimit(50); }} placeholder="Producto, madera, cliente…" className="pl-8 pr-8" />
          {search && <button type="button" aria-label="Limpiar búsqueda" className="absolute right-2 top-2.5" onClick={() => { setSearch(""); setDebouncedSearch(""); setSearchLimit(50); }}><X className="size-4" /></button>}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        <div className="text-xs uppercase font-semibold text-muted-foreground mb-2">
          {ordersOnly ? "Órdenes en curso" : waitingOnly ? "Esperando al cliente" : unsentOnly ? "Pendientes de envío" : pricingOnly ? "Pendientes desde septiembre de 2026" : searching ? "Resultados en todo el historial" : monthLabel(currentYear, currentMonth)}
        </div>
        <ul className="space-y-1">
          {(ordersOnly ? orders.data?.sessions : waitingOnly ? waiting.data?.sessions : unsentOnly ? unsent.data?.sessions : pricingOnly ? pending.data?.sessions : searching ? (waitingForSearch ? [] : searchResults.data?.sessions) : sessions.data)?.map((s, index, rows) => (
            <li key={s.id}>
              {pendingOnly && (index === 0 || rows[index - 1].folder !== s.folder) && <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-muted-foreground">{monthLabel(s.year, s.month)}</h3>}
              <div
                className={`w-full px-2 py-1.5 rounded text-sm transition-colors ${
                  activeId === s.id
                    ? "bg-primary/10 text-primary"
                    : "hover:bg-muted"
                }`}
              >
                <button onClick={() => onSelect(s.id)} className="w-full text-left">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate">{sessionLabel(s)}</span>
                  </div>
                  <div className="text-xs font-medium text-foreground">{s.request_label}</div>
                  <PricingStatus session={s} />
                  {pendingOnly && brandId === "pirone" && <div className="text-[10px] text-muted-foreground">{s.brand_id === "pirone" ? "Juan Pirone" : "La Casa del Carpintero"}</div>}
                  <div className="text-[10px] text-muted-foreground truncate">
                    {isAdmin ? `Solicita: ${s.requested_by}` : s.factory_order ? `Pedido: ${s.title || s.requested_by}` : s.total > 0 ? `Importe: ${formatMoney(s.total)}` : "Importe pendiente"}
                  </div>
                  {isAdmin && brandId === "casa" && s.client_sent && <div className="text-[10px] text-muted-foreground">{sentSummary(s)}</div>}
                  {orderAge(s) && (
                    <div className="text-[10px] text-muted-foreground truncate">
                      {orderAge(s)}
                    </div>
                  )}
                  {(!isAdmin || showWorkflow) && (
                    <div className="text-[10px] text-muted-foreground truncate">
                      {ordersOnly ? currentStep(s) : depositSummary(s) || currentStep(s)}
                    </div>
                  )}
                  <div className="text-[10px] text-muted-foreground">
                    {formatDistanceToNow(new Date(s.updated_at), {
                      addSuffix: true,
                      locale: es,
                    })}
                  </div>
                </button>
                {progressControls(s)}
              </div>
            </li>
          ))}
        </ul>
        {!pendingOnly && !searching && sessions.isPending && <p className="text-xs text-muted-foreground" role="status">Cargando cotizaciones del mes…</p>}
        {!pendingOnly && !searching && sessions.error && <button type="button" className="text-xs text-destructive underline" onClick={() => sessions.refetch()}>No se pudo cargar el mes actual. Reintentar</button>}
        {!pendingOnly && !searching && !sessions.error && sessions.data?.length === 0 && (
          <div className="rounded border border-dashed px-2 py-3 text-xs text-muted-foreground">
            Sin cotizaciones este mes.
          </div>
        )}

        {pricingOnly && <div className="my-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          {pending.isPending ? "Cargando pendientes…" : pending.error ? "No se pudieron cargar los pendientes." : pendingCount === 0 ? "No hay cotizaciones pendientes de precio." : `${pendingCount} cotizaciones pendientes de precio`}
        </div>}
        {pricingOnly && pending.data?.has_more && <Button variant="outline" size="sm" onClick={() => setPendingLimit((limit) => limit + 50)}>Ver más pendientes</Button>}
        {unsentOnly && <div className="my-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          {unsent.isPending ? "Cargando pedidos por enviar…" : unsent.error ? <button type="button" className="text-destructive underline" onClick={() => unsent.refetch()}>No se pudieron cargar los pedidos. Reintentar</button> : unsentCount === 0 ? "No hay cotizaciones pendientes de envío." : `${unsentCount} cotizaciones pendientes de envío`}
        </div>}
        {unsentOnly && unsent.data?.has_more && <Button variant="outline" size="sm" onClick={() => setUnsentLimit((limit) => limit + 50)}>Ver más pendientes</Button>}
        {waitingOnly && <div className="my-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          {waiting.isPending ? "Cargando cotizaciones…" : waiting.error ? <button type="button" className="text-destructive underline" onClick={() => waiting.refetch()}>No se pudieron cargar las cotizaciones. Reintentar</button> : waiting.data?.pending_count === 0 ? "No hay cotizaciones esperando al cliente." : `${waiting.data?.pending_count} cotizaciones esperando al cliente`}
        </div>}
        {waitingOnly && waiting.data?.has_more && <Button variant="outline" size="sm" onClick={() => setWaitingLimit((limit) => limit + 50)}>Ver más cotizaciones</Button>}
        {ordersOnly && <div className="my-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          {orders.isPending ? "Cargando órdenes…" : orders.error ? <button type="button" className="text-destructive underline" onClick={() => orders.refetch()}>No se pudieron cargar las órdenes. Reintentar</button> : orders.data?.pending_count === 0 ? "No hay órdenes en curso." : `${orders.data?.pending_count} órdenes en curso`}
        </div>}
        {ordersOnly && orders.data?.has_more && <Button variant="outline" size="sm" onClick={() => setOrdersLimit((limit) => limit + 50)}>Ver más órdenes</Button>}
        {searching && <div className="my-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          {waitingForSearch ? "Buscando…" : searchResults.error ? "No se pudo buscar. Intentá nuevamente." : `${searchResults.data?.sessions.length ?? 0} cotizaciones encontradas`}
        </div>}
        {searching && searchResults.error && <Button variant="outline" size="sm" onClick={() => searchResults.refetch()}>Reintentar</Button>}
        {searching && !waitingForSearch && searchResults.data?.has_more && <Button variant="outline" size="sm" onClick={() => setSearchLimit((limit) => limit + 50)}>Ver más resultados</Button>}
        {!pendingOnly && !searching && <>
        <div className="mt-5 text-xs uppercase font-semibold text-muted-foreground mb-2">
          Archivo por meses
        </div>
        <div className="space-y-2">
          {archiveMonths.map((m) => (
            <details key={m.folder} className="rounded border bg-background/60">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-2 py-1.5 text-sm">
                <Folder className="h-4 w-4 text-muted-foreground" />
                <span className="flex-1 truncate">{monthLabel(m.year, m.month)}</span>
                <span className="text-[10px] text-muted-foreground">{m.count}</span>
              </summary>
              <ul className="border-t p-1 space-y-1">
                {m.sessions.map((s) => (
                  <li key={s.id}>
                    <button
                      onClick={() => onSelect(s.id)}
                      className={`w-full rounded px-2 py-1 text-left text-xs transition-colors ${
                        activeId === s.id
                          ? "bg-primary/10 text-primary"
                          : "hover:bg-muted"
                      }`}
                    >
                      <div className="truncate">{sessionLabel(s)}</div>
                      <div className="text-xs font-medium">{s.request_label}</div>
                      <PricingStatus session={s} />
                      {isAdmin && brandId === "casa" && s.client_sent && <span className="block text-[10px] text-muted-foreground">{sentSummary(s)}</span>}
                      <div className="text-[10px] text-muted-foreground">
                        {s.folder}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          ))}
          {archive.isPending && <p className="text-xs text-muted-foreground" role="status">Cargando historial…</p>}
          {archive.error && <button type="button" className="text-xs text-destructive underline" onClick={() => archive.refetch()}>No se pudo cargar el historial. Reintentar</button>}
          {!archive.isPending && !archive.error && archiveMonths.length === 0 && (
            <div className="text-xs text-muted-foreground">
              Todavia no hay meses archivados.
            </div>
          )}
        </div>
        </>}
      </div>
      <div className="border-t p-3 max-h-[40%] overflow-y-auto">
        <MemoryPanel />
      </div>
    </aside>
  );
}
