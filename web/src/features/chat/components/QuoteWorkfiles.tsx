"use client";

import { useId } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Paperclip } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Workfile = {
  id: string;
  filename: string;
  created_at: string;
  uploaded_by: string;
};

async function readResult(response: Response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.error ?? (response.status === 413 ? "Máximo 5 MB por archivo" : "No se pudo acceder al archivo"));
  }
  return data;
}

export function QuoteWorkfiles({ sessionId }: { sessionId: string }) {
  const inputId = useId();
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/workfiles`;
  const key = ["quote-workfiles", sessionId] as const;
  const client = useQueryClient();
  const files = useQuery({
    queryKey: key,
    queryFn: async ({ signal }): Promise<Workfile[]> => (await readResult(await fetch(path, { signal }))).files,
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (!file.size || file.size > 5 * 1024 * 1024) throw new Error("Seleccioná un archivo de hasta 5 MB");
      const body = new FormData();
      body.append("file", file);
      return readResult(await fetch(path, { method: "POST", body }));
    },
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm"><Paperclip className="size-4" /> Archivo de trabajo</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-xs text-muted-foreground">
          Guardá el archivo con el que se armó la cotización. Podés descargarlo, ajustarlo y volver a subirlo sin perder las versiones anteriores. No se envía al cliente.
        </p>
        <Label htmlFor={inputId}>{upload.isPending ? "Subiendo archivo…" : "Subir archivo (máx. 5 MB)"}</Label>
        <Input id={inputId} type="file" disabled={upload.isPending} accept=".xlsx,.xls,.xlsm,.ods,.csv,.pdf,.docx,.doc,.odt,.txt"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) upload.mutate(file);
          }} />
        {upload.error ? <p role="alert" className="text-xs text-destructive">{upload.error.message}</p> : null}
        {upload.isSuccess ? <p role="status" className="text-xs text-muted-foreground">Archivo guardado.</p> : null}
        {files.error ? <p role="alert" className="text-xs text-destructive">{files.error.message}</p> : null}
        {files.isPending ? <p className="text-xs text-muted-foreground">Consultando archivos…</p> : null}
        {files.data?.length ? (
          <ul className="divide-y">
            {files.data.map((file, index) => (
              <li key={file.id} className="py-2">
                <a className="flex items-center gap-2 break-all text-sm font-medium text-primary hover:underline"
                  href={`${path}?file=${encodeURIComponent(file.id)}`}>
                  <Download className="size-4 shrink-0" /> {file.filename}
                </a>
                <p className="text-xs text-muted-foreground">
                  {index === 0 ? "Última carga · " : ""}{new Date(file.created_at).toLocaleString("es-UY", { timeZone: "America/Montevideo" })} · {file.uploaded_by}
                </p>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}
