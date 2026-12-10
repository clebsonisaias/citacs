import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { diasRetencao, viaFuncao } from './lgpd-util';

const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * LGPD no banco do CITacs:
 * - retenção automática (art. 15/16): apaga auditoria e ztp_logs mais velhos que
 *   RETENCAO_DIAS (padrão 180), uma vez por dia;
 * - pedidos do titular cliente (art. 18): consultar e anonimizar o que o CITacs
 *   guarda de um login PPPoE.
 *
 * Com a migração 005 aplicada, o usuário da API não apaga nem altera a auditoria
 * direto: passa pelas funções citacs_* (SECURITY DEFINER), que só fazem isso.
 * Sem a 005, cai no SQL direto (comportamento antigo).
 */
@Injectable()
export class LgpdService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LgpdService.name);
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  private timers: NodeJS.Timeout[] = [];

  onModuleInit() {
    if (process.env.RETENCAO_AUTOMATICA === 'false') {
      this.logger.warn('Retenção automática desligada (RETENCAO_AUTOMATICA=false).');
      return;
    }
    const rodar = () => void this.expurgarRetencao().catch((e) => this.logger.error(`Expurgo de retenção falhou: ${(e as Error).message}`));
    const t1 = setTimeout(rodar, 5 * 60 * 1000);
    const t2 = setInterval(rodar, DIA_MS);
    t1.unref();
    t2.unref();
    this.timers = [t1, t2];
  }

  async onModuleDestroy() {
    this.timers.forEach((t) => clearTimeout(t));
    await this.pool.end().catch(() => undefined);
  }

  /** Apaga o que passou do prazo. Devolve quantos registros saíram de cada tabela. */
  async expurgarRetencao(dias = diasRetencao(process.env.RETENCAO_DIAS)) {
    const auditoria = await viaFuncao(this.pool, 'citacs_expurgar_auditoria', [dias], async () =>
      (await this.pool.query(`DELETE FROM auditoria WHERE quando < now() - make_interval(days => $1)`, [dias])).rowCount ?? 0,
    );
    const ztp = await viaFuncao(this.pool, 'citacs_expurgar_ztp', [dias], async () =>
      (await this.pool.query(`DELETE FROM ztp_logs WHERE criado_em < now() - make_interval(days => $1)`, [dias])).rowCount ?? 0,
    ).catch(() => 0); // ztp_logs pode não existir ainda (criada na 1ª chamada do ZTP)
    // Lixo de curto prazo: sessões vencidas e contadores de tentativa de login antigos.
    await this.pool.query(`DELETE FROM sessoes WHERE expira_em < now()`).catch(() => undefined);
    await this.pool.query(`DELETE FROM tentativas_login WHERE primeira_falha < now() - interval '1 day'`).catch(() => undefined);
    this.logger.log(`Retenção (${dias} dias): ${auditoria} registro(s) de auditoria e ${ztp} de ZTP removidos.`);
    return { dias, auditoria, ztp };
  }

  /** Tudo o que o CITacs guarda sobre um login PPPoE (pedido de acesso do titular, art. 18, II). */
  async consultarAssinante(login: string) {
    const ztp = await this.pool
      .query(
        `SELECT criado_em AS "criadoEm", serial, mac, fabricante, modelo, cliente_nome AS "clienteNome",
                contrato_id AS "contratoId", pppoe_login AS "pppoeLogin", vlan, wifi_ssid AS "wifiSsid", status, detalhes
           FROM ztp_logs WHERE pppoe_login = $1 ORDER BY criado_em DESC LIMIT 500`,
        [login],
      )
      .catch(() => ({ rows: [] as unknown[] }));
    const auditoria = await this.pool.query(
      `SELECT quando, login AS "quemFez", acao, alvo, resultado, detalhe
         FROM auditoria WHERE strpos(detalhe::text, to_json($1::text)::text) > 0 ORDER BY quando DESC LIMIT 500`,
      [login],
    );
    return {
      login,
      ztp: ztp.rows,
      auditoria: auditoria.rows,
      observacao:
        'Telemetria do roteador fica no GenieACS e cadastro/contrato no SGP: o pedido do titular também precisa ser atendido nesses sistemas.',
    };
  }

  /** Anonimiza os registros do CITacs ligados ao login PPPoE (pedido de exclusão, art. 18, VI). */
  async anonimizarAssinante(login: string) {
    const ztp = await viaFuncao(this.pool, 'citacs_anonimizar_assinante_ztp', [login], async () =>
      (
        await this.pool.query(
          `UPDATE ztp_logs SET cliente_nome = 'titular excluído', contrato_id = NULL, pppoe_login = NULL, wifi_ssid = NULL, mac = NULL, detalhes = NULL
            WHERE pppoe_login = $1`,
          [login],
        )
      ).rowCount ?? 0,
    ).catch(() => 0);
    const auditoria = await viaFuncao(this.pool, 'citacs_anonimizar_assinante_auditoria', [login], async () =>
      (
        await this.pool.query(
          `UPDATE auditoria SET detalhe = '{"anonimizado":"LGPD"}'::jsonb WHERE strpos(detalhe::text, to_json($1::text)::text) > 0`,
          [login],
        )
      ).rowCount ?? 0,
    );
    return { auditoria, ztp };
  }
}
