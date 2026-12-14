import type { CausaQuedaOnu, ResumoQuedasOnu } from '@citacs/shared';

/**
 * Quedas repetidas de uma ONU só.
 *
 * Quando a ONU cai várias vezes e os vizinhos da mesma PON não caem junto, o
 * problema está na casa do cliente, não na rede:
 *  - por energia (Dying Gasp): fonte da ONU, tomada, extensão ou disjuntor.
 *    Resolve trocando a fonte, sem técnico de fibra;
 *  - por fibra (LOS que volta sozinho): mau contato no conector ou no drop.
 *
 * Funções puras, sem Nest, para rodar nos testes com `node --test`.
 */

export interface QuedaRegistrada {
  onuId: string;
  /** Momento da queda em ms. */
  quando: number;
  causa: CausaQuedaOnu;
  /** OLT + slot + PON, para saber se os vizinhos caíram junto. */
  chavePon: string;
}

export const REGRAS_QUEDAS = {
  janelaDias: 7,
  /** Quedas isoladas na janela para virar alerta. */
  minimoIsoladas: 3,
  /** Outra ONU da mesma PON caindo neste intervalo conta como queda coletiva, não isolada. */
  vizinhoMin: 10,
} as const;

const MIN = 60_000;

/**
 * Resume as quedas de cada ONU na janela, marcando as isoladas (nenhum vizinho da
 * PON caiu perto do mesmo horário). Só devolve as ONUs com quedas.
 */
export function resumirQuedas(
  quedas: QuedaRegistrada[],
  agora: number,
  regras: { janelaDias: number; minimoIsoladas: number; vizinhoMin: number } = REGRAS_QUEDAS,
): Map<string, ResumoQuedasOnu> {
  const inicio = agora - regras.janelaDias * 24 * 60 * MIN;
  const naJanela = quedas.filter((q) => q.quando >= inicio && q.quando <= agora);

  // Quedas de cada PON em ordem, para achar vizinhos que caíram perto do mesmo horário.
  const porPon = new Map<string, QuedaRegistrada[]>();
  for (const q of naJanela) {
    const l = porPon.get(q.chavePon) ?? [];
    l.push(q);
    porPon.set(q.chavePon, l);
  }
  const coletiva = (q: QuedaRegistrada) =>
    (porPon.get(q.chavePon) ?? []).some((o) => o.onuId !== q.onuId && Math.abs(o.quando - q.quando) <= regras.vizinhoMin * MIN);

  const porOnu = new Map<string, ResumoQuedasOnu>();
  for (const q of naJanela) {
    const r =
      porOnu.get(q.onuId) ??
      ({ janelaDias: regras.janelaDias, total: 0, isoladas: 0, energiaIsoladas: 0, fibraIsoladas: 0, ultimaEm: null, repetida: false, veredito: null } as ResumoQuedasOnu);
    r.total++;
    if (!coletiva(q)) {
      r.isoladas++;
      if (q.causa === 'energia') r.energiaIsoladas++;
      if (q.causa === 'fibra') r.fibraIsoladas++;
    }
    if (!r.ultimaEm || q.quando > Date.parse(r.ultimaEm)) r.ultimaEm = new Date(q.quando).toISOString();
    porOnu.set(q.onuId, r);
  }

  for (const r of porOnu.values()) {
    r.repetida = r.isoladas >= regras.minimoIsoladas;
    r.veredito = r.repetida ? vereditoQuedas(r) : null;
  }
  return porOnu;
}

/** Texto para o suporte: causa provável, ação e o que evitar. */
export function vereditoQuedas(r: ResumoQuedasOnu): { causa: 'energia' | 'fibra' | 'mista' | 'desconhecida'; diagnostico: string; acao: string; evitar: string } {
  const dias = `${r.janelaDias} dias`;
  const base = `${r.isoladas} quedas isoladas em ${dias} (vizinhos da mesma PON não caíram junto)`;
  const conhecidas = r.energiaIsoladas + r.fibraIsoladas;

  if (conhecidas > 0 && r.energiaIsoladas / conhecidas >= 0.7) {
    return {
      causa: 'energia',
      diagnostico: `${base}, ${r.energiaIsoladas} delas por falta de energia (Dying Gasp). Como só esta casa cai, o problema é a fonte da ONU, a tomada, uma extensão/filtro de linha ou o disjuntor do cliente.`,
      acao: 'Perguntar ao cliente se a ONU está em extensão ou filtro de linha e se a luz da casa oscila. Trocar a fonte da ONU (pode ir pelo próprio cliente ou num retorno rápido).',
      evitar: 'Mandar técnico de fibra ou trocar a ONU: a fibra está boa.',
    };
  }
  if (conhecidas > 0 && r.fibraIsoladas / conhecidas >= 0.7) {
    return {
      causa: 'fibra',
      diagnostico: `${base}, ${r.fibraIsoladas} delas por perda de sinal (LOS) que volta sozinha. Isso é mau contato: conector frouxo, drop sendo pisado/prensado ou emenda ruim no PTO.`,
      acao: 'Agendar visita para refazer/limpar o conector na ONU e no PTO e revisar o drop (porta, janela, poste).',
      evitar: 'Trocar a ONU ou a fonte: a falha é óptica.',
    };
  }
  if (conhecidas > 0) {
    return {
      causa: 'mista',
      diagnostico: `${base}: ${r.energiaIsoladas} por energia e ${r.fibraIsoladas} por fibra.`,
      acao: 'Trocar a fonte da ONU e, se as quedas por LOS continuarem, revisar conectores e drop.',
      evitar: 'Abrir OS de rede: os vizinhos não são afetados.',
    };
  }
  return {
    causa: 'desconhecida',
    diagnostico: `${base}, sem causa informada pela OLT.`,
    acao: 'Ver na OLT o motivo das quedas e confirmar com o cliente se a ONU fica desligada de propósito.',
    evitar: 'Abrir OS de rede: os vizinhos não são afetados.',
  };
}
