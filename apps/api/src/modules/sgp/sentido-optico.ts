import type { AnaliseSentidoOptico, SentidoOptico } from '@citacs/shared';

/**
 * Sinal óptico por sentido: descida (OLT → ONU, Rx da ONU) × subida (ONU → OLT, Rx na OLT).
 *
 * Comparar os dois sentidos diz o que o técnico deve levar:
 *  - os dois ruins: o caminho físico (drop, conector, CTO) perde nos dois sentidos;
 *  - só a subida ruim: o laser da ONU está fraco (a fibra é a mesma nos dois sentidos);
 *  - só a descida ruim: curva apertada/dobra no drop, que perde mais em 1490 nm
 *    (descida) que em 1310 nm (subida); a ONU não precisa ser trocada.
 *
 * Funções puras, sem Nest, para rodar nos testes com `node --test`.
 */

export const LIMITES_OPTICOS = {
  /** Rx da ONU (descida, GPON classe B+): abaixo disso perde margem; abaixo do crítico, cai com chuva/calor. */
  descidaAtencao: -25,
  descidaCritica: -27,
  /** Rx na OLT (subida): sensibilidade típica do módulo da PON fica perto de -28/-30 dBm. */
  subidaAtencao: -28,
  subidaCritica: -30,
  /** Tx da ONU abaixo disso indica laser gasto (o normal fica entre +0,5 e +5 dBm). */
  txOnuFraco: 0.5,
} as const;

export interface LeituraOptica {
  rx?: number | null;
  oltRx?: number | null;
  tx?: number | null;
}

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  // 0 dBm e -40 aparecem quando a ONU está caída: não são medida.
  return Number.isFinite(n) && n !== 0 && n > -38 ? n : null;
};

/** Lê os três valores do formato da lista do SGP (info_rx, info_olt_rx, info_tx). */
export function leituraDoSgp(o: any): LeituraOptica {
  return { rx: num(o?.info_rx), oltRx: num(o?.info_olt_rx), tx: num(o?.info_tx) };
}

const fmt = (v: number) => `${v.toFixed(2)} dBm`;

/** Decide em qual sentido está a perda e o que o técnico deve levar. */
export function analisarSentidoOptico(l: LeituraOptica): AnaliseSentidoOptico {
  const rx = num(l.rx);
  const oltRx = num(l.oltRx);
  const tx = num(l.tx);
  const L = LIMITES_OPTICOS;

  if (rx == null && oltRx == null) {
    return { sentido: 'sem_dados', comparado: false, gravidade: null, diagnostico: 'A OLT não informou o sinal da ONU.', acao: '', levar: '' };
  }

  const descidaRuim = rx != null && rx < L.descidaAtencao;
  const subidaRuim = oltRx != null && oltRx < L.subidaAtencao;
  const descidaCritica = rx != null && rx < L.descidaCritica;
  const subidaCritica = oltRx != null && oltRx < L.subidaCritica;
  const gravidade = descidaCritica || subidaCritica ? 'critica' : 'alta';
  const medidas = [rx != null ? `Rx da ONU ${fmt(rx)}` : null, oltRx != null ? `Rx na OLT ${fmt(oltRx)}` : null]
    .filter(Boolean)
    .join(', ');

  // Só dá para dizer "só um sentido" quando os dois foram medidos.
  const comparado = rx != null && oltRx != null;
  let sentido: SentidoOptico;
  if (descidaRuim && subidaRuim) sentido = 'ambos';
  else if (subidaRuim) sentido = 'so_subida';
  else if (descidaRuim) sentido = 'so_descida';
  else {
    const txt = comparado ? `Sinal bom nos dois sentidos (${medidas}).` : `Sinal bom (${medidas}).`;
    return { sentido: 'ok', comparado, gravidade: null, diagnostico: txt, acao: '', levar: '' };
  }

  if (sentido === 'ambos') {
    return {
      sentido,
      comparado,
      gravidade,
      diagnostico: `Perda nos dois sentidos (${medidas}): o problema está no caminho da fibra (drop, conector ou CTO), não na ONU.`,
      acao: 'Medir na CTO e no PTO, limpar/refazer conectores e procurar emenda ou drop danificado.',
      levar: 'Kit de fibra: power meter, limpeza de conector, conectores de campo e máquina de fusão. ONU reserva não deve ser necessária.',
    };
  }

  if (sentido === 'so_subida') {
    const laserFraco = tx != null && tx < L.txOnuFraco;
    const semDescida = comparado ? '' : ' A OLT não mandou o Rx da ONU, então a descida não foi comparada.';
    return {
      sentido,
      comparado,
      gravidade,
      diagnostico: laserFraco
        ? `Só a subida está ruim (${medidas}) e o laser da ONU transmite pouco (Tx ${fmt(tx!)}): ONU com laser gasto.${semDescida}`
        : `Só a subida está ruim (${medidas}): a fibra é a mesma nos dois sentidos, então o mais provável é o laser da ONU fraco ou o conector do lado da ONU sujo.${semDescida}`,
      acao: laserFraco
        ? 'Trocar a ONU. Não precisa mexer na fibra.'
        : 'Limpar o conector na ONU e medir de novo; se a subida seguir ruim, trocar a ONU.',
      levar: 'ONU reserva e kit de limpeza de conector. Máquina de fusão não deve ser necessária.',
    };
  }

  const semSubida = ' A OLT não mandou o Rx da subida, então os sentidos não foram comparados.';
  return {
    sentido,
    comparado,
    gravidade,
    diagnostico:
      comparado
        ? `Só a descida está ruim (${medidas}): curva apertada ou dobra no drop perde mais no comprimento de onda da descida (1490 nm). A ONU transmite bem.`
        : `Sinal da descida ruim (${medidas}).${semSubida}`,
    acao:
      comparado
        ? 'Percorrer o drop procurando dobra, grampo apertado ou curva fechada (inclusive dentro da casa e na caixa de emenda).'
        : 'Medir na CTO e no PTO, limpar conectores e revisar o drop.',
    levar:
      comparado
        ? 'Kit de limpeza e power meter. ONU reserva não deve ser necessária.'
        : 'Kit de fibra: power meter, limpeza de conector e conectores de campo.',
  };
}

export interface OnuComSentido {
  chavePon: string;
  analise: AnaliseSentidoOptico;
}

/**
 * Se muitas ONUs da mesma PON têm só a subida (ou só a descida) ruim, o defeito é
 * o módulo da PON na OLT, não as casas. Devolve as PONs nessa situação.
 * Exige um mínimo de ONUs afetadas e que sejam a maioria das ONUs com medida na PON.
 */
export function ponsComDefeitoDeModulo(
  onus: OnuComSentido[],
  minimo = 3,
  fracao = 0.5,
): Array<{ chavePon: string; sentido: 'so_subida' | 'so_descida'; afetadas: number; medidas: number }> {
  const porPon = new Map<string, { medidas: number; subida: number; descida: number }>();
  for (const o of onus) {
    // Só ONUs medidas nos dois sentidos contam: sem um deles, não há como saber qual falha.
    if (!o.analise.comparado) continue;
    const g = porPon.get(o.chavePon) ?? { medidas: 0, subida: 0, descida: 0 };
    g.medidas++;
    if (o.analise.sentido === 'so_subida') g.subida++;
    if (o.analise.sentido === 'so_descida') g.descida++;
    porPon.set(o.chavePon, g);
  }
  const saida: Array<{ chavePon: string; sentido: 'so_subida' | 'so_descida'; afetadas: number; medidas: number }> = [];
  for (const [chavePon, g] of porPon) {
    if (g.subida >= minimo && g.subida / g.medidas >= fracao) {
      saida.push({ chavePon, sentido: 'so_subida', afetadas: g.subida, medidas: g.medidas });
    } else if (g.descida >= minimo && g.descida / g.medidas >= fracao) {
      saida.push({ chavePon, sentido: 'so_descida', afetadas: g.descida, medidas: g.medidas });
    }
  }
  return saida;
}
