"use client";

import { useState } from "react";
import { Copy, Gauge, Loader2 } from "lucide-react";

interface VereditoLentidao {
  origem: "link" | "wifi_cobertura" | "wifi_banda" | "aparelhos" | "sem_evidencia";
  titulo: string;
  explicacao: string;
  oferecer: string;
  fraseCliente: string;
}

const COR: Record<VereditoLentidao["origem"], string> = {
  link: "bg-rose-500/10 border-rose-500/20",
  wifi_cobertura: "bg-amber-500/10 border-amber-500/20",
  wifi_banda: "bg-sky-500/10 border-sky-500/20",
  aparelhos: "bg-violet-500/10 border-violet-500/20",
  sem_evidencia: "bg-secondary/30 border-border",
};

/** "O cliente diz que está lento": responde se é o link ou o Wi-Fi e o que oferecer. */
export function LentidaoCard({ cpeId }: { cpeId: string }) {
  const [dados, setDados] = useState<{ online: boolean; lentidao: VereditoLentidao | null } | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const [copiado, setCopiado] = useState(false);

  const verificar = () => {
    setCarregando(true);
    setErro("");
    fetch(`/api/cpes/${encodeURIComponent(cpeId)}/lentidao`)
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(json?.message || `Erro ${res.status}`);
        setDados(json);
      })
      .catch((e: Error) => setErro(e.message))
      .finally(() => setCarregando(false));
  };

  const copiar = (texto: string) => {
    navigator.clipboard?.writeText(texto).then(() => {
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    });
  };

  const l = dados?.lentidao;

  return (
    <div className="p-5 rounded-2xl bg-card border border-border space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="w-4 h-4 text-primary" />
          <h3 className="font-semibold text-sm text-white">Cliente reclama de lentidão?</h3>
        </div>
        <button
          onClick={verificar}
          disabled={carregando}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-primary/10 hover:bg-primary/20 border border-primary/20 text-primary transition-all disabled:opacity-50"
        >
          {carregando && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{dados ? "Verificar de novo" : "Link ou Wi-Fi?"}</span>
        </button>
      </div>

      {!dados && !erro && (
        <p className="text-xs text-muted-foreground">
          Compara o link (fibra, PPPoE, velocidade negociada) com o sinal de cada aparelho no Wi-Fi para dizer onde está a lentidão.
        </p>
      )}

      {erro && <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-xs text-destructive">{erro}</div>}

      {dados && !dados.online && (
        <p className="text-xs text-muted-foreground">O roteador está sem contato com o ACS: não dá para medir agora.</p>
      )}

      {l && (
        <div className={`p-3 rounded-xl border text-xs space-y-1.5 ${COR[l.origem]}`}>
          <p className="font-semibold text-foreground">{l.titulo}</p>
          <p className="text-zinc-300 leading-relaxed">{l.explicacao}</p>
          <p className="text-zinc-300 leading-relaxed">
            <span className="font-semibold text-foreground">O que fazer: </span>
            {l.oferecer}
          </p>
          <div className="flex items-start justify-between gap-2 pt-1.5 border-t border-border/40">
            <p className="text-zinc-400 italic leading-relaxed">“{l.fraseCliente}”</p>
            <button
              onClick={() => copiar(l.fraseCliente)}
              title="Copiar mensagem para o cliente"
              className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-secondary hover:bg-secondary/80 border border-border text-foreground"
            >
              <Copy className="w-3 h-3" />
              {copiado ? "Copiada" : "Copiar"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
