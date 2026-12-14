import type { AchadoSaudeOnu } from '@citacs/shared';

/**
 * Saúde do hardware da ONU: temperatura, tensão e corrente do laser.
 *
 *  - Temperatura alta: ONU no sol, em nicho fechado ou sobre outro aparelho quente.
 *    Calor acelera o desgaste do laser e causa quedas à tarde.
 *  - Tensão fora de 3,3 V ±5%: fonte da ONU fraca ou com defeito.
 *  - Corrente do laser (bias) alta: o laser está gasto e a ONU compensa com mais
 *    corrente para manter a potência. Costuma vir antes de o Tx cair.
 *
 * Funções puras, sem Nest, para rodar nos testes com `node --test`.
 */

export const LIMITES_SAUDE = {
  temperaturaAtencao: 65,
  temperaturaCritica: 75,
  tensaoMin: 3.1,
  tensaoMax: 3.5,
  /** Fora dessa faixa a leitura é lixo (ex.: 0 V de ONU caída). */
  tensaoPlausivel: [2.5, 4] as const,
  biasAtencao: 40,
  biasCritico: 60,
  txFraco: 0.5,
} as const;

export interface LeituraSaude {
  temperaturaC?: number | null;
  voltagemV?: number | null;
  biasMa?: number | null;
  txDbm?: number | null;
}

/** Lista o que está fora do normal; vazio quando está tudo bem ou não há leitura. */
export function analisarSaudeOnu(l: LeituraSaude): AchadoSaudeOnu[] {
  const L = LIMITES_SAUDE;
  const achados: AchadoSaudeOnu[] = [];
  const t = l.temperaturaC;
  const v = l.voltagemV;
  const b = l.biasMa;
  const tx = l.txDbm;

  if (t != null && Number.isFinite(t) && t >= L.temperaturaAtencao) {
    achados.push({
      tipo: 'temperatura',
      gravidade: t >= L.temperaturaCritica ? 'critica' : 'alta',
      diagnostico: `ONU quente (${t} °C). Calor desgasta o laser e costuma causar quedas nas horas mais quentes do dia.`,
      acao: 'Perguntar ao cliente onde a ONU fica: tirar do sol, de nicho fechado ou de cima de outro aparelho e deixar ventilada.',
    });
  }

  if (v != null && Number.isFinite(v) && v >= L.tensaoPlausivel[0] && v <= L.tensaoPlausivel[1] && (v < L.tensaoMin || v > L.tensaoMax)) {
    achados.push({
      tipo: 'tensao',
      gravidade: v < 3.0 || v > 3.6 ? 'critica' : 'alta',
      diagnostico: `Tensão da ONU fora do normal (${v} V; o normal é 3,3 V). A fonte da ONU está fraca ou com defeito.`,
      acao: 'Trocar a fonte da ONU. Se o cliente usa extensão ou filtro de linha, ligar direto na tomada.',
    });
  }

  if (b != null && Number.isFinite(b) && b >= L.biasAtencao) {
    const txBaixo = tx != null && tx < L.txFraco;
    achados.push({
      tipo: 'laser',
      gravidade: b >= L.biasCritico || txBaixo ? 'critica' : 'alta',
      diagnostico: txBaixo
        ? `Laser da ONU no fim da vida: corrente alta (${b} mA) e potência de saída já caindo (Tx ${tx} dBm).`
        : `Laser da ONU gasto: precisa de muita corrente (${b} mA) para manter a potência. Ainda funciona, mas tende a falhar.`,
      acao: 'Programar a troca da ONU na próxima visita ou quando o cliente puder, antes de ela parar.',
    });
  }

  return achados;
}

/** Lê a corrente do laser do texto da OLT ("Laser bias current(mA) : 12"). */
export function extrairBias(texto: string | null | undefined): number | null {
  const m = texto?.match(/(?:laser\s*)?bias\s*current\s*\(m?A\)\s*[:=]\s*(-?\d+(?:\.\d+)?)/i);
  return m ? parseFloat(m[1]) : null;
}
