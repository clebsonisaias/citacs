"use client";

import { useEffect, useState } from "react";
import { Loader2, MessageSquare } from "lucide-react";

/** Status dos alertas de queda em massa no WhatsApp do NOC e botão de teste. */
export function AlertasWhatsappCard() {
  const [status, setStatus] = useState<{ configurado: boolean; destino: string | null } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<{ ok: boolean; texto: string } | null>(null);

  useEffect(() => {
    fetch("/api/noc/alertas")
      .then((r) => (r.ok ? r.json() : null))
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  const testar = async () => {
    setEnviando(true);
    setResultado(null);
    try {
      const r = await fetch("/api/noc/alertas/teste", { method: "POST" });
      const corpo = await r.json().catch(() => null);
      if (!r.ok) throw new Error(corpo?.message || `Erro ${r.status}`);
      setResultado({ ok: true, texto: "Mensagem de teste enviada. Confira o WhatsApp." });
    } catch (e) {
      setResultado({ ok: false, texto: (e as Error).message });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-emerald-400" />
          Alertas do NOC no WhatsApp
        </h2>
        <button
          onClick={testar}
          disabled={enviando || !status?.configurado}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 text-emerald-400 disabled:opacity-50"
        >
          {enviando && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          Enviar teste
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        A cada 5 minutos o Radar procura quedas em massa e avisa o chat do NOC pelo WAHA: incidente novo, mudança de tipo,
        piora forte e normalização.
      </p>
      {status && (
        <p className="text-xs">
          {status.configurado ? (
            <span className="text-emerald-400">Ligado. Destino: {status.destino}</span>
          ) : (
            <span className="text-amber-400">
              Desligado. Configure na API: WAHA_URL, WAHA_API_KEY (se o WAHA pedir), WAHA_SESSION (padrão “default”) e
              NOC_WHATSAPP_CHAT (id do grupo, ex.: 1203...@g.us, ou número com DDD).
            </span>
          )}
        </p>
      )}
      {resultado && <p className={`text-xs ${resultado.ok ? "text-emerald-400" : "text-destructive"}`}>{resultado.texto}</p>}
    </section>
  );
}
