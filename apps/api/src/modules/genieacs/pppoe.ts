/**
 * Por que o PPPoE não conecta, pelo LastConnectionError que o roteador informa no TR-069
 * (TR-098 WANPPPConnection e TR-181 PPP.Interface usam os mesmos códigos).
 *
 * Separa o que é do atendimento (senha, bloqueio financeiro) do que é da rede
 * (BRAS sem resposta, VLAN, pool de IP), para ninguém mandar técnico à casa
 * por um problema que não é físico.
 *
 * Funções puras, sem Nest, para rodar nos testes com `node --test`.
 */

export type CategoriaPpp = 'senha' | 'bloqueio' | 'bras' | 'pool' | 'derrubado_bras' | 'local' | 'desabilitada' | 'desconhecida';

export interface DiagnosticoPpp {
  categoria: CategoriaPpp;
  gravidade: 'alta' | 'media';
  mensagem: string;
  proximoTeste: string;
  evitar: string;
}

export interface ContextoPpp {
  /** Situação do contrato no SGP (ex.: "Ativo", "Suspenso"). */
  contratoStatus?: string | null;
}

/** Contrato que impede a autenticação: suspenso, bloqueado, inadimplente, cancelado ou inativo. */
export const contratoBloqueado = (s?: string | null) => !!s && /suspen|bloque|inadimpl|cancel|inativ|desativ|reduz/i.test(s);

/**
 * Explica o último erro do PPPoE. Null quando não há erro útil
 * (ERROR_NONE, vazio) ou o código é desconhecido e não há o que dizer.
 */
export function explicarErroPpp(erroBruto: string | null | undefined, ctx: ContextoPpp = {}): DiagnosticoPpp | null {
  const erro = (erroBruto ?? '').trim().toUpperCase();
  if (!erro || erro === 'ERROR_NONE' || erro === 'NONE') return null;
  const contrato = ctx.contratoStatus ? ` Contrato no SGP: "${ctx.contratoStatus}".` : '';
  const bloqueado = contratoBloqueado(ctx.contratoStatus);

  if (/AUTHENTICATION_FAILURE|ACCOUNT_DISABLED|ACCOUNT_EXPIRED|PASSWORD_EXPIRED|RESTRICTED_LOGON/.test(erro)) {
    if (bloqueado) {
      return {
        categoria: 'bloqueio', gravidade: 'alta',
        mensagem: `O BRAS recusou o login (${erro}) e o contrato não está ativo: é bloqueio no sistema, não defeito.${contrato}`,
        proximoTeste: 'Ver a situação financeira/contrato no SGP e liberar (ou orientar o pagamento). Depois, desconectar o PPPoE para reconectar na hora.',
        evitar: 'Mandar técnico ou trocar a senha do PPPoE: o login está certo, o contrato é que está bloqueado.',
      };
    }
    return {
      categoria: 'senha', gravidade: 'alta',
      mensagem: `O BRAS recusou o usuário ou a senha do PPPoE (${erro}).${contrato}`,
      proximoTeste: 'Conferir se o usuário e a senha no roteador batem com o SGP (pode ter sido resetado ou trocado) e regravar pelo ACS.',
      evitar: 'Mandar técnico: a fibra e o roteador estão funcionando, só a credencial não confere.',
    };
  }

  if (/ISP_TIME_OUT|NO_ANSWER|NO_CARRIER|NO_DIALTONE|LINE_BUSY|TOO_MANY_LINE_ERRORS/.test(erro)) {
    return {
      categoria: 'bras', gravidade: 'alta',
      mensagem: `O roteador chama o PPPoE e ninguém responde (${erro}): o pedido não chega ao BRAS.`,
      proximoTeste: 'Conferir a VLAN do serviço na ONU/OLT e no roteador (VLAN errada é a causa mais comum) e se o BRAS está no ar para outros clientes da mesma OLT.',
      evitar: 'Trocar a senha do PPPoE: o BRAS nem chegou a ver o login.',
    };
  }

  if (/SERVER_OUT_OF_RESOURCES|IP_CONFIGURATION/.test(erro)) {
    return {
      categoria: 'pool', gravidade: 'alta',
      mensagem: `O BRAS aceitou o login mas não entregou IP (${erro}): pool de endereços cheio ou perfil do plano errado.`,
      proximoTeste: 'Ver no BRAS se o pool de IPs do plano tem endereço livre e se o perfil do cliente no Radius existe.',
      evitar: 'Mandar técnico ou trocar o roteador: é configuração do BRAS.',
    };
  }

  if (/ISP_DISCONNECT/.test(erro)) {
    return {
      categoria: 'derrubado_bras', gravidade: 'media',
      mensagem: `A última queda do PPPoE foi pelo lado do provedor (${erro}): o BRAS ou o SGP derrubou a sessão.${contrato}`,
      proximoTeste: bloqueado
        ? 'O contrato não está ativo: a queda é o bloqueio. Ver o financeiro no SGP.'
        : 'Ver no SGP/Radius se houve desconexão manual, troca de plano ou queda do BRAS no horário.',
      evitar: 'Abrir OS de fibra.',
    };
  }

  if (/NOT_ENABLED_FOR_INTERNET|FORWARDING/.test(erro)) {
    return {
      categoria: 'desabilitada', gravidade: 'alta',
      mensagem: `A conexão de internet está desabilitada no roteador (${erro}).`,
      proximoTeste: 'Habilitar a WAN PPPoE pelo ACS ou reaplicar a configuração do cliente.',
      evitar: 'Mandar técnico antes de olhar a configuração remota.',
    };
  }

  if (/USER_DISCONNECT|IDLE_DISCONNECT|COMMAND_ABORTED/.test(erro)) {
    return {
      categoria: 'local', gravidade: 'media',
      mensagem: `A última queda do PPPoE foi pelo próprio roteador (${erro}): reinício, alguém mexendo na configuração ou desconexão por inatividade.`,
      proximoTeste: 'Ver o uptime do roteador e perguntar ao cliente se ele reiniciou ou mexeu no aparelho.',
      evitar: 'Abrir OS de rede.',
    };
  }

  return null;
}
