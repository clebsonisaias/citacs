"use client";

import { useEffect, useState } from "react";
import type { CausaQuedaOnu, IncidenteFibra, TipoIncidenteFibra } from "@citacs/shared";
import { AlertCircle, CheckCircle2, ChevronDown, Copy, Layers, Loader2, MapPin, PlugZap, Server, Unplug, Zap } from "lucide-react";

const TIPOS: Record<TipoIncidenteFibra, { rotulo: string; cor: string }> = {
  QUEDA_ENERGIA: { rotulo: "Queda de energia", cor: "bg-amber-500/10 border-amber-500/25 text-amber-300" },
  ROMPIMENTO_CABO: { rotulo: "Rompimento de cabo", cor: "bg-rose-500/10 border-rose-500/25 text-rose-400" },
  FALHA_CTO: { rotulo: "Falha na CTO", cor: "bg-sky-500/10 border-sky-500/25 text-sky-300" },
  QUEDA_PON: { rotulo: "Causa indefinida", cor: "bg-zinc-500/10 border-zinc-500/25 text-zinc-300" },
  FALHA_PORTA_PON: { rotulo: "PON inteira (porta/SFP/tronco)", cor: "bg-orange-500/10 border-orange-500/25 text-orange-300" },
  FALHA_OLT: { rotulo: "OLT inteira fora", cor: "bg-red-600/15 border-red-600/30 text-red-300" },
};

const CAUSAS: Record<CausaQuedaOnu, { rotulo: string; cor: string }> = {
  energia: { rotulo: "Energia", cor: "text-amber-300" },
  fibra: { rotulo: "Fibra (LOS)", cor: "text-rose-400" },
  manual: { rotulo: "Manual", cor: "text-zinc-400" },
  desconhecida: { rotulo: "Sem causa", cor: "text-zinc-500" },
};

function hora(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Quedas em massa por PON, separando falta de energia (Dying Gasp) de rompimento (LOS).
 * Carrega à parte dos alertas: a consulta da causa na OLT pode levar alguns segundos.
 */
export function QuedasEmMassa({ recarregar }: { recarregar: number }) {
  const [dados, setDados] = useState<IncidenteFibra[] | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [aberto, setAberto] = useState<string | null>(null);
  const [copiado, setCopiado] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    setErro("");
    fetch("/api/cpes/radar/incidentes")
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(json?.message || `Erro ${res.status}`);
        if (vivo) setDados(Array.isArray(json) ? json : []);
      })
      .catch((e: Error) => vivo && setErro(e.message))
      .finally(() => vivo && setCarregando(false));
    return () => {
      vivo = false;
    };
  }, [recarregar]);

  const copiar = (id: string, texto: string) => {
    navigator.clipboard.writeText(texto);
    setCopiado(id);
    setTimeout(() => setCopiado(null), 3000);
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          <Zap className="w-4 h-4 text-amber-400" />
          Quedas em massa
        </h2>
        <span className="text-[11px] text-muted-foreground">PONs com 3+ clientes caídos · causa lida da OLT</span>
      </div>

      {carregando && (
        <div className="p-4 rounded-2xl bg-card border border-border flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin text-primary" />
          Consultando na OLT se as quedas foram por energia ou fibra...
        </div>
      )}

      {!carregando && erro && (
        <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-xs text-destructive flex items-center gap-2">
          <AlertCircle className="w-4 h-4" />
          <span>Não deu para carregar as quedas em massa: {erro}</span>
        </div>
      )}

      {!carregando && !erro && dados?.length === 0 && (
        <div className="p-4 rounded-2xl bg-card border border-border flex items-center gap-2 text-xs text-muted-foreground">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          Nenhuma PON com queda em massa agora.
        </div>
      )}

      {!carregando &&
        !erro &&
        dados?.map((inc) => {
          const t = TIPOS[inc.tipo] ?? TIPOS.QUEDA_PON;
          const energia = inc.tipo === "QUEDA_ENERGIA";
          const c = inc.contagemCausas;
          const textoOs =
            `[${energia ? "QUEDA DE ENERGIA" : "INCIDENTE DE REDE"} - NOC]\n` +
            `OLT: ${inc.oltNome} | Slot/PON: ${inc.slot}/${inc.pon}\n` +
            `CTOs: ${inc.ctosAfetadas.join(", ") || "-"}\n` +
            `Clientes afetados: ${inc.totalClientesAfetados} (energia ${c?.energia ?? 0}, fibra ${c?.fibra ?? 0})\n` +
            `Início: ${hora(inc.horarioInicio)}\n` +
            `Diagnóstico: ${inc.diagnosticoIa}\n` +
            `Ação: ${inc.acaoRecomendadaFusao}`;

          return (
            <div key={inc.id} className="p-5 rounded-2xl bg-card border border-border space-y-3 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold border flex items-center gap-1 ${t.cor}`}>
                    {energia ? <PlugZap className="w-3.5 h-3.5" /> : <Unplug className="w-3.5 h-3.5" />}
                    {t.rotulo}
                  </span>
                  <span className="text-sm font-semibold text-white">
                    {inc.totalClientesAfetados} clientes caídos
                    {inc.totalOnusNaPon ? ` de ${inc.totalOnusNaPon} na PON` : ""}
                  </span>
                  <span className="text-[11px] text-muted-foreground">confiança {inc.probabilidadeRompimento}%</span>
                </div>
                <span className="text-[11px] text-muted-foreground font-mono">desde {hora(inc.horarioInicio)}</span>
              </div>

              <div className="flex flex-wrap items-center gap-3 p-2.5 rounded-xl bg-secondary/30 border border-border/40 text-xs font-mono">
                <span className="flex items-center gap-1.5 text-zinc-300">
                  <Server className="w-3.5 h-3.5 text-primary" /> OLT: {inc.oltNome}
                </span>
                <span className="flex items-center gap-1 text-zinc-400">
                  <Layers className="w-3.5 h-3.5" /> Slot/PON: {inc.slot}/{inc.pon}
                </span>
                {inc.ctosAfetadas.length > 0 && (
                  <span className="flex items-center gap-1 text-sky-400 font-semibold">
                    <MapPin className="w-3.5 h-3.5" /> CTOs: {inc.ctosAfetadas.slice(0, 4).join(", ")}
                    {inc.ctosAfetadas.length > 4 ? ` +${inc.ctosAfetadas.length - 4}` : ""}
                  </span>
                )}
                {c && (
                  <span className="flex items-center gap-2 text-zinc-400">
                    <span className="text-amber-300">⚡ {c.energia} energia</span>
                    <span className="text-rose-400">✂ {c.fibra} fibra</span>
                    {c.desconhecida > 0 && <span className="text-zinc-500">? {c.desconhecida} sem causa</span>}
                  </span>
                )}
              </div>

              <div className="space-y-2 text-xs">
                <p className="p-3 rounded-xl bg-primary/10 border border-primary/20 text-zinc-200 leading-relaxed">{inc.diagnosticoIa}</p>
                <p className="p-3 rounded-xl bg-secondary/40 border border-border text-muted-foreground leading-relaxed">
                  <span className="font-semibold text-foreground">Ação: </span>
                  {inc.acaoRecomendadaFusao}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40">
                <button
                  onClick={() => copiar(inc.id, textoOs)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-secondary hover:bg-secondary/80 border border-border text-foreground transition-all"
                >
                  <Copy className="w-3.5 h-3.5 text-primary" />
                  <span>{copiado === inc.id ? "✓ Copiado!" : energia ? "Copiar aviso para o NOC" : "Copiar OS"}</span>
                </button>
                <button
                  onClick={() => setAberto(aberto === inc.id ? null : inc.id)}
                  aria-expanded={aberto === inc.id}
                  className="flex items-center gap-1 text-xs text-primary hover:underline font-semibold"
                >
                  {aberto === inc.id ? "Ocultar clientes" : "Ver clientes"}
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform ${aberto === inc.id ? "rotate-180" : ""}`} />
                </button>
              </div>

              {aberto === inc.id && (
                <div className="overflow-x-auto rounded-xl border border-border/40">
                  <table className="w-full text-xs">
                    <thead className="bg-secondary/30 text-muted-foreground">
                      <tr>
                        <th className="text-left font-medium px-3 py-2">Cliente</th>
                        <th className="text-left font-medium px-3 py-2">Login</th>
                        <th className="text-left font-medium px-3 py-2">CTO</th>
                        <th className="text-left font-medium px-3 py-2">Causa na OLT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inc.clientes.map((cl, i) => {
                        const causa = CAUSAS[cl.causaQueda ?? "desconhecida"];
                        return (
                          <tr key={`${cl.login}-${i}`} className="border-t border-border/30">
                            <td className="px-3 py-1.5 text-zinc-200">{cl.nome}</td>
                            <td className="px-3 py-1.5 font-mono text-muted-foreground">{cl.login}</td>
                            <td className="px-3 py-1.5 text-sky-400">{cl.cto || "-"}</td>
                            <td className={`px-3 py-1.5 ${causa.cor}`} title={cl.motivoQuedaBruto || undefined}>
                              {causa.rotulo}
                              {cl.motivoQuedaBruto ? <span className="text-zinc-500 font-mono"> ({cl.motivoQuedaBruto})</span> : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
    </section>
  );
}
