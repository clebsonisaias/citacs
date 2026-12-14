import type { CausaQuedaOnu, TipoIncidenteFibra } from '@citacs/shared';

/**
 * Causa da queda de ONUs (Dying Gasp x LOS).
 *
 * Quando a energia cai, a ONU usa a reserva do capacitor para mandar à OLT o
 * aviso Dying Gasp antes de apagar. Se a OLT registra esse aviso, a fibra está
 * boa e o problema é energia; se a ONU some sem aviso (LOS/LOSi/LOFi), o
 * problema é óptico (cabo, drop, conector). O aviso vai só para a OLT: o ACS
 * (TR-069) nunca o recebe, por isso a causa é lida do SGP/OLT.
 *
 * Funções puras, sem Nest, para rodar nos testes com `node --test`.
 */

// Linha da causa como cada OLT escreve:
//   Huawei (display ont info):  "Last down cause          : dying-gasp"
//   Outras marcas (Zyxel etc.): "Last Down Reason: Dying Gasp", "Offline reason = LOS"
const LINHA_CAUSA =
  /(?:last\s*down\s*(?:cause|reason)|last\s*offline\s*(?:cause|reason)|offline\s*(?:cause|reason)|down\s*(?:cause|reason)|deregist(?:er|ration)\s*reason)\s*[:=]\s*([^\r\n]+)/i;

// "Last down time : 2026-12-14 03:10:22+08:00" (Huawei; pode vir com " DST" no fim).
const LINHA_HORA =
  /(?:last\s*down\s*time|last\s*offline\s*time|offline\s*time)\s*[:=]\s*([^\r\n]+)/i;

/** Lê o texto bruto que a OLT devolve e tira o motivo da última queda. */
export function extrairMotivoQueda(texto: string | null | undefined): string | null {
  if (!texto) return null;
  const m = texto.match(LINHA_CAUSA);
  const v = m?.[1]?.trim();
  if (!v || v === '-' || /^(?:none|n\/a|null)$/i.test(v)) return null;
  return v;
}

/** Momento da última queda em ISO, ou null se a OLT não informar ou vier num formato desconhecido. */
export function extrairHoraQueda(texto: string | null | undefined): string | null {
  if (!texto) return null;
  const m = texto.match(LINHA_HORA);
  if (!m) return null;
  const bruto = m[1].trim().replace(/\s+DST$/i, '');
  if (!bruto || bruto === '-') return null;
  // "2026-12-14 03:10:22+08:00" → "2026-12-14T03:10:22+08:00"
  const iso = bruto.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, '$1T$2');
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const ENERGIA = /dying|\bdgi?\b|power[\s_-]*(?:off|fail|failure|down|loss|lost)|sem\s*energia|falta\s*de\s*energia/i;
const FIBRA =
  /\blos[ia]?\b|\blof[ia]?\b|loss\s*of\s*(?:signal|frame)|link[\s_-]*(?:loss|down|lost)|\bsfi\b|\bloami?\b|\bloai\b|\bdowi\b|fiber|fibra|optical/i;
const MANUAL =
  /deactiv|desativ|\breset\b|reboot|reinici|re-?regist|deleted|delete|removed|\bring\b|manual|disable|shutdown\s*by|by\s*(?:user|operator|cli|nms)|upgrade/i;

/** Classifica o texto da OLT numa causa. */
export function classificarCausaQueda(motivo: string | null | undefined): CausaQuedaOnu {
  if (!motivo) return 'desconhecida';
  // Ação do operador vem antes ("power off by user" é manual, não falta de luz),
  // mas "dying-gasp" é sempre energia, mesmo se o texto tiver outra palavra.
  if (MANUAL.test(motivo) && !/dying/i.test(motivo)) return 'manual';
  if (ENERGIA.test(motivo)) return 'energia';
  if (FIBRA.test(motivo)) return 'fibra';
  return 'desconhecida';
}

export function contagemVazia(): Record<CausaQuedaOnu, number> {
  return { energia: 0, fibra: 0, manual: 0, desconhecida: 0 };
}

export interface DecisaoIncidente {
  tipo: TipoIncidenteFibra;
  probabilidade: number;
  /** Energia e fibra juntas na mesma PON (ex.: árvore derrubou poste e cabo). */
  misto: boolean;
}

/**
 * Decide o tipo de um grupo de ONUs caídas na mesma PON.
 * Só conta causas conhecidas (energia/fibra); manual e desconhecida não pesam.
 */
export function decidirTipoIncidente(
  contagem: Record<CausaQuedaOnu, number>,
  totalCtos: number,
): DecisaoIncidente {
  const conhecidas = contagem.energia + contagem.fibra;
  const pctEnergia = conhecidas ? contagem.energia / conhecidas : 0;
  const pctFibra = conhecidas ? contagem.fibra / conhecidas : 0;
  const misto = contagem.energia >= 1 && contagem.fibra >= 1 && pctEnergia >= 0.25 && pctFibra >= 0.25;
  const tipoFibra: TipoIncidenteFibra = totalCtos >= 2 ? 'ROMPIMENTO_CABO' : 'FALHA_CTO';

  if (conhecidas === 0) {
    // Sem causa da OLT: mesmo critério de antes, com confiança menor.
    return { tipo: tipoFibra, probabilidade: totalCtos >= 2 ? 80 : 70, misto: false };
  }
  if (contagem.energia >= 2 && pctEnergia >= 0.6) {
    return { tipo: 'QUEDA_ENERGIA', probabilidade: Math.round(pctEnergia * 100), misto };
  }
  if (pctFibra >= 0.5) {
    const base = totalCtos >= 2 ? 90 : 85;
    return { tipo: tipoFibra, probabilidade: Math.min(99, Math.round(base + (pctFibra - 0.5) * 18)), misto };
  }
  return { tipo: 'QUEDA_PON', probabilidade: 50, misto };
}

export interface AlcanceQueda {
  /** ONUs caídas nesta PON. */
  caidas: number;
  /** Todas as ONUs desta PON na lista do SGP. */
  totalNaPon: number;
  /** PONs desta OLT com (quase) todas as ONUs caídas. */
  ponsInteirasNaOlt: number;
  /** PONs desta OLT com ONUs na lista. */
  totalPonsNaOlt: number;
}

/** PON com pelo menos 90% das ONUs caídas (e ao menos 4 ONUs, para não decidir com 3 casas). */
export const ponInteira = (caidas: number, total: number) => total >= 4 && caidas / total >= 0.9;

/**
 * A PON inteira caiu por fibra (ou sem causa): o defeito está antes do primeiro splitter
 * (porta/SFP da OLT, cordão no DIO ou tronco antes do splitter primário). Todas as PONs
 * da OLT juntas: a OLT ou o POP. Queda de energia (Dying Gasp) não muda: é a região sem luz.
 */
export function refinarPorAlcance(d: DecisaoIncidente, a: AlcanceQueda): DecisaoIncidente {
  if (d.tipo === 'QUEDA_ENERGIA' || !ponInteira(a.caidas, a.totalNaPon)) return d;
  if (a.totalPonsNaOlt >= 2 && a.ponsInteirasNaOlt === a.totalPonsNaOlt) {
    return { ...d, tipo: 'FALHA_OLT', probabilidade: 90 };
  }
  return { ...d, tipo: 'FALHA_PORTA_PON', probabilidade: 90 };
}

/** Queda de energia que já passou desse tempo merece olhar: a luz pode ter voltado e a fibra estar rompida. */
export const ENERGIA_LIMITE_MS = 2 * 60 * 60 * 1000;

/** Roda `fn` em `itens` com no máximo `limite` chamadas ao mesmo tempo, mantendo a ordem. */
export async function mapComLimite<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = new Array(itens.length);
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      saida[i] = await fn(itens[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhador));
  return saida;
}
