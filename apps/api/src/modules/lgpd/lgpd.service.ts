import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { diasRetencao, LIMITE_ANONIMIZAR, regexLogin, semTabela, viaFuncao } from './lgpd-util';

/** Linhas da auditoria em que o login aparece num VALOR de texto do detalhe (nunca numa chave). */
const AUDITORIA_DO_LOGIN = `detalhe IS NOT NULL AND EXISTS (
  SELECT 1 FROM jsonb_path_query(detalhe, 'strict $.**') v
   WHERE jsonb_typeof(v) = 'string' AND lower(v #>> '{}') ~ $1)`;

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

  /** Apaga o que passou do prazo. Cada tabela é independente: a falha de uma não para as outras. */
  async expurgarRetencao(dias = diasRetencao(process.env.RETENCAO_DIAS)) {
    const passo = async (nome: string, f: () => Promise<number>) => {
      try {
        return await f();
      } catch (e) {
        if (!semTabela(e)) this.logger.error(`Retenção (${nome}) falhou: ${(e as Error).message}`);
        return 0;
      }
    };
    const auditoria = await passo('auditoria', () =>
      viaFuncao(this.pool, 'citacs_expurgar_auditoria', [dias], async () =>
        (await this.pool.query(`DELETE FROM auditoria WHERE quando < now() - make_interval(days => $1)`, [dias])).rowCount ?? 0,
      ),
    );
    const ztp = await passo('ztp_logs', () =>
      viaFuncao(this.pool, 'citacs_expurgar_ztp', [dias], async () =>
        (await this.pool.query(`DELETE FROM ztp_logs WHERE criado_em < now() - make_interval(days => $1)`, [dias])).rowCount ?? 0,
      ),
    );
    // Lixo de curto prazo: sessões vencidas e contadores de tentativa de login antigos.
    await passo('sessoes', async () => (await this.pool.query(`DELETE FROM sessoes WHERE expira_em < now()`)).rowCount ?? 0);
    await passo('tentativas_login', async () =>
      (await this.pool.query(`DELETE FROM tentativas_login WHERE primeira_falha < now() - interval '1 day'`)).rowCount ?? 0,
    );
    this.logger.log(`Retenção (${dias} dias): ${auditoria} registro(s) de auditoria e ${ztp} de ZTP removidos.`);
    return { dias, auditoria, ztp };
  }

  /** Tudo o que o CITacs guarda sobre um login PPPoE (pedido de acesso do titular, art. 18, II). */
  async consultarAssinante(login: string) {
    const ztp = await this.pool
      .query(
        `SELECT criado_em AS "criadoEm", serial, mac, fabricante, modelo, cliente_nome AS "clienteNome",
                contrato_id AS "contratoId", pppoe_login AS "pppoeLogin", vlan, wifi_ssid AS "wifiSsid", status, detalhes
           FROM ztp_logs
          WHERE lower(pppoe_login) = lower($1)
             OR (pppoe_login IS NULL AND serial IN (SELECT serial FROM ztp_logs WHERE lower(pppoe_login) = lower($1)))
          ORDER BY criado_em DESC LIMIT 500`,
        [login],
      )
      .catch((e) => {
        if (semTabela(e)) return { rows: [] as unknown[] };
        throw e;
      });
    const auditoria = await this.pool.query(
      `SELECT quando, login AS "quemFez", acao, alvo, resultado, detalhe
         FROM auditoria WHERE ${AUDITORIA_DO_LOGIN} ORDER BY quando DESC LIMIT 500`,
      [regexLogin(login)],
    );
    return {
      login,
      encontrado: ztp.rows.length + auditoria.rows.length > 0,
      ztp: ztp.rows,
      auditoria: auditoria.rows,
      observacao:
        'Telemetria do roteador fica no GenieACS e cadastro/contrato no SGP: o pedido do titular também precisa ser atendido nesses sistemas.',
    };
  }

  /** Anonimiza os registros do CITacs ligados ao login PPPoE (pedido de exclusão, art. 18, VI). */
  async anonimizarAssinante(login: string) {
    // Auditoria primeiro: se ela recusar (pedido amplo demais), nada foi mexido.
    const auditoria = await viaFuncao(this.pool, 'citacs_anonimizar_assinante_auditoria', [login], async () => {
      const regex = regexLogin(login);
      const { rows } = await this.pool.query(`SELECT count(*)::int AS n FROM auditoria WHERE ${AUDITORIA_DO_LOGIN}`, [regex]);
      if (rows[0].n > LIMITE_ANONIMIZAR) {
        throw new BadRequestException(`O pedido pegaria ${rows[0].n} registros da auditoria; confira o login`);
      }
      return (await this.pool.query(`UPDATE auditoria SET detalhe = '{"anonimizado":"LGPD"}'::jsonb WHERE ${AUDITORIA_DO_LOGIN}`, [regex])).rowCount ?? 0;
    }).catch((e) => {
      // A função do banco recusa com RAISE (P0001) quando passaria do limite.
      if ((e as { code?: string })?.code === 'P0001') throw new BadRequestException((e as Error).message);
      throw e;
    });
    const ztp = await viaFuncao(this.pool, 'citacs_anonimizar_assinante_ztp', [login], async () =>
      (
        await this.pool.query(
          `UPDATE ztp_logs SET serial = 'anonimizado', cliente_nome = 'titular excluído', contrato_id = NULL, pppoe_login = NULL,
                  wifi_ssid = NULL, mac = NULL, detalhes = NULL
            WHERE lower(pppoe_login) = lower($1)
               OR (pppoe_login IS NULL AND serial IN (SELECT serial FROM ztp_logs WHERE lower(pppoe_login) = lower($1)))`,
          [login],
        )
      ).rowCount ?? 0,
    ).catch((e) => {
      if (semTabela(e)) return 0;
      throw e;
    });
    return { auditoria, ztp, encontrado: auditoria + ztp > 0 };
  }
}
