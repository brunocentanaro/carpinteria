"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useQueryState } from "nuqs";

import { useBrandEnvironment } from "@/components/BrandEnvironmentProvider";
import { getAuthMe, getSession, qk } from "./api";
import { ChatColumn, ConfirmedClientHeader } from "./components/ChatColumn";
import { QuotationPanel } from "./components/QuotationPanel";
import { SessionsSidebar } from "./components/SessionsSidebar";

export function Chat() {
  // The active session lives in the URL (?sessionId=…) so a conversation is
  // linkable/refreshable. nuqs keeps state and the query string in sync; every
  // setActiveId call updates the URL.
  const { brandId } = useBrandEnvironment();
  const [originParam, setOrigin] = useQueryState("origin");
  const [pendingView, setPendingView] = useQueryState("pending");
  const [sessionIdParam, setActiveId] = useQueryState("sessionId");

  // Back-compat: honor an older ?session=… alias by deriving it (no effect —
  // the nuqs value wins once the user selects/creates a session).
  const legacyId = useSearchParams().get("session");
  const activeId = sessionIdParam ?? legacyId;

  // The chat column and the quotation panel render even when no session is
  // active — the column starts a session lazily on the first message or
  // upload. That avoids creating empty docs every time someone clicks
  // «+ Nueva conversación».
  const sessionQuery = useQuery({
    queryKey: activeId ? qk.session(activeId) : ["session", "none"],
    queryFn: () => (activeId ? getSession(activeId) : null),
    enabled: !!activeId,
  });

  const origin = originParam === "pirone" || (originParam !== "casa" && sessionQuery.data?.brand_id === "pirone") ? "pirone" : "casa";
  const changeOrigin = (value: "casa" | "pirone") => {
    if (value !== origin) setActiveId("");
    setOrigin(value);
  };
  const onCreated = (id: string) => {
    if (brandId === "pirone") setOrigin("pirone");
    setActiveId(id);
  };

  // The owner (área "administracion") sees the agent trace panel for debugging.
  const meQuery = useQuery({ queryKey: ["auth", "me"], queryFn: getAuthMe, staleTime: 5 * 60 * 1000 });
  const isAdmin = meQuery.data?.area === "administracion";
  const isOwner = meQuery.data?.area === "administracion" || !!meQuery.data?.allAccess;
  const quote = sessionQuery.data;
  const canManageProducts = !!(quote && meQuery.data && (quote.brand_id === meQuery.data.brandId || meQuery.data.allAccess) &&
    (isAdmin || quote.user_id === meQuery.data.user));
  const isCasaWorkflow = brandId === "casa" && quote?.brand_id === "casa" && canManageProducts;
  const focusSend = isCasaWorkflow && pendingView === "send" && !quote?.client_sent;
  const focusWaiting = isCasaWorkflow && pendingView === "waiting" && !!quote?.client_sent &&
    !quote.order_number && !quote.deposit_amount && quote.client_accepted !== "no";
  const focusQuote = focusSend || focusWaiting;
  const quotationPane = useRef<HTMLElement>(null);
  useEffect(() => {
    if (quotationPane.current) quotationPane.current.scrollTop = 0;
  }, [activeId, focusSend, focusWaiting]);
  const onOrderStarted = () => {
    if (brandId === "casa" && pendingView === "waiting") setPendingView("orders");
  };

  return (
    <div className="flex h-screen min-w-0 overflow-hidden">
      <SessionsSidebar activeId={activeId} onSelect={setActiveId} origin={origin} onOriginChange={changeOrigin} />
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {brandId === "pirone" && <div className="border-b bg-muted/30 px-4 py-2 text-sm font-medium">
          {sessionQuery.data ? (sessionQuery.data.brand_id === "pirone" ? "Cotización propia de Juan Pirone" : "Cotización de La Casa del Carpintero") : "Las nuevas cotizaciones se crean a nombre de Juan Pirone"}
        </div>}
        <div className={focusQuote
          ? "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,2fr)_minmax(0,1fr)] overflow-hidden lg:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)] lg:grid-rows-[minmax(0,1fr)]"
          : "flex min-h-0 flex-1 overflow-hidden"}>
          <div className={focusQuote
            ? "order-2 flex min-h-0 min-w-0 flex-col overflow-hidden border-t lg:order-1 lg:border-t-0"
            : "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"}>
            {focusQuote && <h2 className="shrink-0 border-b px-4 py-2 text-xs font-semibold text-muted-foreground">Chat de la cotización</h2>}
            <ChatColumn
              session={quote ?? null}
              onSessionCreated={onCreated}
              isOwner={isOwner}
              onOrderStarted={onOrderStarted}
              compact={focusQuote}
            />
          </div>
          <aside ref={quotationPane} aria-label="Cotización" className={focusQuote
            ? "order-1 min-w-0 overflow-y-auto bg-muted/30 lg:order-2 lg:border-l"
            : "hidden min-w-[480px] flex-1 overflow-y-auto border-l bg-muted/30 xl:block"}>
            {focusWaiting && quote && <ConfirmedClientHeader key={quote.id} session={quote} onOrderStarted={onOrderStarted} depositMode />}
            <QuotationPanel session={quote ?? null} isAdmin={isAdmin} canManageProducts={canManageProducts} focusSend={focusSend} onSent={() => {
              if (isCasaWorkflow && pendingView === "send") setPendingView("waiting");
            }} />
          </aside>
        </div>
      </section>
    </div>
  );
}
