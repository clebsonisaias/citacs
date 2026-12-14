/**
 * ONU online na OLT, mas o roteador sumiu do ACS.
 *
 * Se a fibra está boa (a OLT vê a ONU) e o roteador parou de mandar Inform,
 * o defeito está no roteador, não na rede:
 *  - PPPoE ativo no BRAS: a internet funciona, só o TR-069 se perdeu
 *    (URL/senha do ACS mudou, TR-069 desligado ou o roteador foi trocado);
 *  - PPPoE caído: roteador travado, desligado ou cabo solto entre a ONU e o
 *    roteador. Reiniciar/conferir o cabo resolve sem técnico de fibra.
 *
 * Funções puras, sem Nest, para rodar nos testes com `node --test`.
 */

export const normalizarLoginPpp = (s: unknown) => String(s ?? '').trim().toLowerCase();

/**
 * Serial GPON em hexadecimal, para comparar o "phy_addr" do SGP com o serial do ACS.
 * "HWTC1A2B3C4D" e "HWTC-1A2B3C4D" viram "485754431A2B3C4D"; hexadecimal fica como está.
 */
export function serialGponHex(s: unknown): string | null {
  const limpo = String(s ?? '').trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!limpo) return null;
  const m = limpo.match(/^([A-Z]{4})([0-9A-F]{8})$/);
  if (m) return Buffer.from(m[1], 'ascii').toString('hex').toUpperCase() + m[2];
  return /^[0-9A-F]{16}$/.test(limpo) ? limpo : null;
}

/** ONU com sinal na lista do SGP (o contrário do critério de ONU caída do Radar). */
export function onuComSinal(o: any): boolean {
  const rx = o?.info_rx ? parseFloat(o.info_rx) : null;
  return rx !== null && Number.isFinite(rx) && rx > -38 && rx !== 0;
}

export interface CpeResumo {
  id: string;
  serialNumber?: string;
  pppoeUsername?: string;
  online: boolean;
  lastInform?: string | null;
}

export interface SumidoDoAcs<O = any> {
  onu: O;
  cpe: CpeResumo;
  /** A ONU é o próprio roteador (casou pelo serial) ou um roteador atrás dela (casou pelo login). */
  casouPor: 'serial' | 'login';
}

/**
 * ONUs com sinal na OLT cujo roteador no ACS está sem contato.
 * Ignora roteadores sem contato há mais de `maxDias` (provavelmente trocados ou recolhidos).
 */
export function encontrarSumidosDoAcs<O = any>(onus: O[], cpes: CpeResumo[], agora = Date.now(), maxDias = 30): SumidoDoAcs<O>[] {
  const porSerial = new Map<string, CpeResumo>();
  const porLogin = new Map<string, CpeResumo>();
  for (const c of cpes) {
    const sn = serialGponHex(c.serialNumber);
    if (sn) porSerial.set(sn, c);
    const login = normalizarLoginPpp(c.pppoeUsername);
    // Com o mesmo login em dois roteadores, vale o que falou por último.
    if (login) {
      const atual = porLogin.get(login);
      if (!atual || Date.parse(c.lastInform ?? '') > Date.parse(atual.lastInform ?? '')) porLogin.set(login, c);
    }
  }

  const saida: SumidoDoAcs<O>[] = [];
  for (const onu of onus) {
    if (!onuComSinal(onu)) continue;
    const o: any = onu;
    const sn = serialGponHex(o.phy_addr);
    const porSn = sn ? porSerial.get(sn) : undefined;
    const login = normalizarLoginPpp(o.service_login || o.login);
    const cpe = porSn ?? (login ? porLogin.get(login) : undefined);
    if (!cpe || cpe.online) continue;
    const ultimo = Date.parse(cpe.lastInform ?? '');
    if (!Number.isFinite(ultimo) || agora - ultimo > maxDias * 86_400_000) continue;
    saida.push({ onu, cpe, casouPor: porSn ? 'serial' : 'login' });
  }
  return saida;
}

export interface VereditoSumido {
  gravidade: 'alta' | 'media';
  diagnostico: string;
  acao: string;
  evitar: string;
}

/** Explica o roteador sumido conforme o PPPoE no BRAS (true ativo, false caído, null sem saber). */
export function vereditoSumido(casouPor: 'serial' | 'login', pppoeAtivo: boolean | null): VereditoSumido {
  const fibraOk = 'A ONU está online na OLT, então a fibra está boa';
  if (pppoeAtivo === true) {
    return {
      gravidade: 'media',
      diagnostico: `${fibraOk} e o PPPoE está ativo: o cliente navega. Só o ACS perdeu o contato (TR-069 desligado, URL/senha do ACS alterada ou roteador trocado).`,
      acao: 'Sem urgência para o cliente. Reaplicar a configuração do TR-069 no roteador; se ele foi trocado, atualizar o cadastro.',
      evitar: 'Mandar técnico: a internet do cliente está funcionando.',
    };
  }
  const travado = casouPor === 'serial'
    ? 'a parte de roteador da ONT travou (a parte óptica segue respondendo à OLT)'
    : 'o roteador está travado ou desligado, ou o cabo entre a ONU e o roteador soltou';
  return {
    gravidade: 'alta',
    diagnostico: pppoeAtivo === false
      ? `${fibraOk}, mas o PPPoE caiu e o roteador não fala com o ACS: ${travado}.`
      : `${fibraOk}, mas o roteador não fala com o ACS: ${travado}.`,
    acao: casouPor === 'serial'
      ? 'Pedir ao cliente para tirar a ONT da tomada por 10 s. Se não voltar, reiniciar a ONT pela OLT.'
      : 'Pedir ao cliente para conferir se o roteador está ligado, o cabo entre a ONU e a porta WAN do roteador, e tirar o roteador da tomada por 10 s.',
    evitar: 'Mandar técnico de fibra: a OLT está vendo a ONU.',
  };
}
