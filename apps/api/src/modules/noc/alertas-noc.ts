import type { IncidenteFibra, TipoIncidenteFibra } from '@citacs/shared';

/**
 * Alertas do NOC no WhatsApp: decide o que avisar a cada varredura e monta o texto.
 * Funções puras, sem Nest, para rodar nos testes com `node --test`.
 */

/** Incidente já avisado, como fica guardado entre as varreduras. */
export interface IncidenteAvisado {
  chave: string;
  tipo: TipoIncidenteFibra;
  /** Clientes no último aviso (para avisar de novo só se piorar bastante). */
  clientesAvisados: number;
  ultimoVisto: number;
}

export type MotivoAviso = 'novo' | 'mudou' | 'piorou';

export interface Decisao {
  avisar: Array<{ inc: IncidenteFibra; chave: string; motivo: MotivoAviso; anterior?: IncidenteAvisado }>;
  /** Sumiram há tempo suficiente: avisar que normalizou. */
  normalizados: IncidenteAvisado[];
  /** Estado a guardar para a próxima varredura. */
  estado: IncidenteAvisado[];
}

export const REGRAS_ALERTA = {
  /** Sem ver o incidente por este tempo, ele é dado como normalizado (evita pisca-pisca). */
  normalizaMin: 15,
  /** "Piorou" só com +50% de clientes e pelo menos +3. */
  pioraFator: 1.5,
  pioraMinima: 3,
} as const;

export const chaveIncidente = (i: Pick<IncidenteFibra, 'oltNome' | 'slot' | 'pon'>) => `${i.oltNome}__${i.slot}__${i.pon}`;

export function decidirAvisos(antes: IncidenteAvisado[], atuais: IncidenteFibra[], agora: number, regras = REGRAS_ALERTA): Decisao {
  const porChave = new Map(antes.map((a) => [a.chave, a]));
  const vistos = new Set<string>();
  const avisar: Decisao['avisar'] = [];
  const estado: IncidenteAvisado[] = [];

  for (const inc of atuais) {
    const chave = chaveIncidente(inc);
    vistos.add(chave);
    const ant = porChave.get(chave);
    let motivo: MotivoAviso | null = null;
    if (!ant) motivo = 'novo';
    else if (ant.tipo !== inc.tipo) motivo = 'mudou';
    else if (
      inc.totalClientesAfetados >= ant.clientesAvisados * regras.pioraFator &&
      inc.totalClientesAfetados - ant.clientesAvisados >= regras.pioraMinima
    ) motivo = 'piorou';

    if (motivo) avisar.push({ inc, chave, motivo, anterior: ant });
    estado.push({
      chave,
      tipo: inc.tipo,
      clientesAvisados: motivo ? inc.totalClientesAfetados : ant!.clientesAvisados,
      ultimoVisto: agora,
    });
  }

  const normalizados: IncidenteAvisado[] = [];
  for (const a of antes) {
    if (vistos.has(a.chave)) continue;
    if (agora - a.ultimoVisto >= regras.normalizaMin * 60_000) normalizados.push(a);
    else estado.push(a);
  }
  return { avisar, normalizados, estado };
}

const ROTULO: Record<TipoIncidenteFibra, string> = {
  QUEDA_ENERGIA: '⚡ Queda de energia',
  ROMPIMENTO_CABO: '✂️ Rompimento de cabo',
  FALHA_CTO: '📦 Falha na CTO',
  QUEDA_PON: '❓ Queda na PON (causa indefinida)',
  FALHA_PORTA_PON: '🔌 PON inteira sem sinal',
  FALHA_OLT: '🚨 OLT inteira fora',
};

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });

/** Texto do aviso para o grupo do NOC (formatação do WhatsApp: *negrito*). */
export function textoAviso(inc: IncidenteFibra, motivo: MotivoAviso, linkRadar: string, anterior?: IncidenteAvisado): string {
  const c = inc.contagemCausas;
  const cabecalho =
    motivo === 'novo'
      ? `*${ROTULO[inc.tipo]}*`
      : motivo === 'mudou'
        ? `*${ROTULO[inc.tipo]}* (antes: ${anterior ? ROTULO[anterior.tipo] : '-'})`
        : `*${ROTULO[inc.tipo]}: piorou* (era ${anterior?.clientesAvisados ?? '?'} clientes)`;
  const total = inc.totalOnusNaPon ? ` de ${inc.totalOnusNaPon} na PON` : '';
  const ctos = inc.ctosAfetadas.length ? inc.ctosAfetadas.slice(0, 5).join(', ') + (inc.ctosAfetadas.length > 5 ? '…' : '') : '-';
  return [
    cabecalho,
    `OLT ${inc.oltNome} · PON ${inc.slot}/${inc.pon}`,
    `*${inc.totalClientesAfetados} clientes*${total} · desde ${hora(inc.horarioInicio)}`,
    `CTOs: ${ctos}`,
    `Causa na OLT: ${c.energia} energia, ${c.fibra} fibra${c.desconhecida ? `, ${c.desconhecida} sem causa` : ''}`,
    '',
    `*Ação:* ${inc.acaoRecomendadaFusao}`,
    '',
    linkRadar,
  ].join('\n');
}

export function textoNormalizado(a: IncidenteAvisado, agora: number): string {
  const [olt, slot, pon] = a.chave.split('__');
  return `✅ *Normalizado:* ${ROTULO[a.tipo].replace(/^\S+\s/, '')} na OLT ${olt} · PON ${slot}/${pon} (sem clientes caídos desde ${hora(new Date(a.ultimoVisto).toISOString())}, conferido às ${hora(new Date(agora).toISOString())}).`;
}
