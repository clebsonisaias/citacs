import { CallHandler, ExecutionContext, HttpException, HttpStatus, Injectable, Logger, NestInterceptor, OnModuleDestroy, OnModuleInit, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Pool } from 'pg';
import { Observable, tap } from 'rxjs';
import { ACOES_ESCRITA_INTEGRACAO, Contagem, decidirFreio, FREIO, ipReal, semSegredos } from './auditoria-util';
import { viaFuncao } from '../lgpd/lgpd-util';

export type Resultado = 'ok' | 'erro' | 'bloqueado' | 'pendente';
interface Quem {
  id?: number;
  login: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS auditoria (
  id bigserial PRIMARY KEY,
  quando timestamptz NOT NULL DEFAULT now(),
  usuario_id int,
  login text NOT NULL,
  ip text,
  acao text NOT NULL,
  alvo text,
  resultado text NOT NULL,
  detalhe jsonb,
  conta_no_freio boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS auditoria_quando ON auditoria (quando DESC);`;

/** Marca a rota para ser registrada. `freio: true` também passa pelo freio de escrita. */
export const Auditar = (acao: string, opcoes: { freio?: boolean } = {}) => SetMetadata('auditar', { acao, freio: !!opcoes.freio });

@Injectable()
export class AuditoriaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditoriaService.name);
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 10_000 });
  private pronto?: Promise<void>;

  private db() {
    return (this.pronto ??= this.pool
      .query(SCHEMA)
      .then(
        () => undefined,
        (e) => {
          // Usuário só DML (M5): sem permissão de DDL, as tabelas já existem por migration.
          if (/permission denied|insufficient privilege|must be owner/i.test((e as Error).message)) {
            this.logger.warn('Sem permissão de DDL no banco — assumindo tabelas criadas por migration (M5).');
            return undefined;
          }
          throw e;
        },
      )
      .then(() => this.limparSenhasAntigas())
      .catch((e) => {
        this.pronto = undefined; // banco fora: tenta de novo na próxima chamada
        throw e;
      }));
  }

  /**
   * Item 1 da auditoria (C2): antes da correção, a troca de senha gravava o corpo da
   * requisição (`atual`/`nova`) em texto puro. Na subida, apaga esse corpo dos
   * registros antigos. Idempotente: depois da primeira vez não acha mais nada.
   */
  private async limparSenhasAntigas() {
    try {
      const { rowCount } = await this.pool.query(
        `UPDATE auditoria SET detalhe = detalhe - 'corpo' WHERE acao = 'senha trocada' AND jsonb_typeof(detalhe) = 'object' AND detalhe ? 'corpo'`,
      );
      if (rowCount) this.logger.warn(`Auditoria: ${rowCount} registro(s) de troca de senha tinham a senha em texto puro e foram limpos.`);
    } catch (e) {
      // Com a migração 005 a API não altera mais a auditoria (só INSERT/SELECT). A 005 só é aplicada
      // depois desta limpeza ter rodado uma vez, então aqui não há mais nada a limpar: segue sem ela,
      // senão a trilha inteira (e o freio, que lê a trilha) ficaria fora do ar.
      if ((e as { code?: string })?.code !== '42501') throw e;
    }
  }

  async onModuleInit() {
    await this.db().catch((e) => this.logger.error(`Limpeza de senhas na auditoria falhou, tenta de novo na próxima chamada: ${(e as Error).message}`));
  }

  /** Grava sem nunca derrubar a requisição: se o banco falhar, fica no log da API. */
  async registrar(quem: Quem, acao: string, alvo: string | null, resultado: Resultado, detalhe: unknown, ip: string | null, contaNoFreio = false) {
    try {
      await this.db();
      await this.pool.query(
        `INSERT INTO auditoria (usuario_id, login, ip, acao, alvo, resultado, detalhe, conta_no_freio) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [quem.id ?? null, quem.login, ip, acao, alvo, resultado, JSON.stringify(semSegredos(detalhe) ?? null), contaNoFreio],
      );
    } catch (e) {
      this.logger.error(`Falha ao registrar ${acao} de ${quem.login}: ${(e as Error).message}`);
    }
  }

  /** Quantas alterações (que passaram pelo freio) houve nas janelas do freio. */
  async contagem(usuarioId: number, alvo: string | null): Promise<Contagem> {
    await this.db();
    const { rows } = await this.pool.query(
      `SELECT
         count(*) FILTER (WHERE conta_no_freio AND quando > now() - make_interval(mins => $3)) AS global,
         count(*) FILTER (WHERE conta_no_freio AND quando > now() - make_interval(mins => $3) AND usuario_id = $1) AS usuario,
         -- o roteador soma as alterações do painel e as da integração
         count(*) FILTER (WHERE alvo = $2 AND (conta_no_freio OR acao = ANY($4))) AS "roteadorHora"
       FROM auditoria
       WHERE resultado <> 'bloqueado' AND quando > now() - interval '1 hour'`,
      [usuarioId, alvo, FREIO.janelaMin, ACOES_ESCRITA_INTEGRACAO],
    );
    return { global: +rows[0].global, usuario: +rows[0].usuario, roteadorHora: +rows[0].roteadorHora };
  }

  /**
   * Freio das alterações feitas por integração (AtendeHub/CITchat), à prova de corrida:
   * sob um lock do banco, conta o que o sistema fez na janela do freio e o que o roteador
   * recebeu na última hora (painel + integração) e, se couber, já grava a alteração como
   * `pendente` antes de executar. Requisições simultâneas esperam o lock e enxergam a
   * reserva das anteriores. Gravam com conta_no_freio = false para não esgotar o freio
   * global da equipe. Devolve o id da reserva, ou o motivo do bloqueio (já registrado).
   */
  async reservarIntegracao(
    quem: Quem,
    acao: string,
    alvo: string,
    detalhe: unknown,
    ip: string | null,
    maxSistema: number,
  ): Promise<{ id: number } | { motivo: string }> {
    await this.db();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('citacs:freio-integracao'))`);
      const { rows } = await c.query(
        `SELECT
           count(*) FILTER (WHERE login = $1 AND acao = ANY($3) AND quando > now() - make_interval(mins => $4)) AS sistema,
           count(*) FILTER (WHERE alvo = $2 AND (conta_no_freio OR acao = ANY($3))) AS "roteadorHora"
         FROM auditoria
         WHERE resultado <> 'bloqueado' AND quando > now() - interval '1 hour'`,
        [quem.login, alvo, ACOES_ESCRITA_INTEGRACAO, FREIO.janelaMin],
      );
      const sistema = +rows[0].sistema;
      const roteadorHora = +rows[0].roteadorHora;
      const motivo =
        roteadorHora >= FREIO.roteadorHoraMax
          ? `Freio: este roteador já recebeu ${roteadorHora} alterações na última hora. Aguarde antes de mexer de novo.`
          : sistema >= maxSistema
            ? `Freio: a integração fez ${sistema} alterações em ${FREIO.janelaMin} minutos. Aguarde alguns minutos.`
            : null;
      const { rows: ins } = await c.query(
        `INSERT INTO auditoria (usuario_id, login, ip, acao, alvo, resultado, detalhe, conta_no_freio)
         VALUES (NULL, $1, $2, $3, $4, $5, $6, false) RETURNING id`,
        [quem.login, ip, acao, alvo, motivo ? 'bloqueado' : 'pendente', JSON.stringify(semSegredos(motivo ? { ...(detalhe as object), motivo } : detalhe) ?? null)],
      );
      await c.query('COMMIT');
      return motivo ? { motivo } : { id: Number(ins[0].id) };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e; // sem conseguir contar, não altera o roteador (falha fechada)
    } finally {
      c.release();
    }
  }

  /** Fecha a reserva com o resultado da alteração. */
  async concluirReserva(id: number, resultado: 'ok' | 'erro', detalhe: unknown) {
    try {
      const corpo = JSON.stringify(semSegredos(detalhe) ?? null);
      // Com a migração 005, o usuário da API só fecha a reserva por esta função (só 'pendente' vira 'ok'/'erro').
      await viaFuncao(this.pool, 'citacs_concluir_reserva', [id, resultado, corpo], async () =>
        (await this.pool.query(`UPDATE auditoria SET resultado = $2, detalhe = $3 WHERE id = $1 AND resultado = 'pendente'`, [id, resultado, corpo])).rowCount ?? 0,
      );
    } catch (e) {
      // A reserva fica como "pendente" e segue contando no freio; só o resultado se perde.
      this.logger.error(`Falha ao concluir a reserva ${id}: ${(e as Error).message}`);
    }
  }

  async listar(limite = 300) {
    await this.db();
    const { rows } = await this.pool.query(
      `SELECT id, quando, login, ip, acao, alvo, resultado, detalhe FROM auditoria ORDER BY quando DESC LIMIT $1`,
      [Math.min(Math.max(limite, 1), 1000)],
    );
    return rows;
  }

  /** Expurgo de registros antigos (B8): mantém só os últimos `dias` (padrão 180). */
  async expurgarAntigos(dias = 180): Promise<number> {
    await this.db();
    // Com a migração 005, o usuário da API não apaga a auditoria direto (só por esta função, mínimo 30 dias).
    const rowCount = await viaFuncao(this.pool, 'citacs_expurgar_auditoria', [dias], async () =>
      (await this.pool.query(`DELETE FROM auditoria WHERE quando < now() - make_interval(days => $1)`, [dias])).rowCount ?? 0,
    );
    this.logger.log(`Expurgo auditoria: ${rowCount} registro(s) com mais de ${dias} dias removidos.`);
    return rowCount ?? 0;
  }

  onModuleDestroy() {
    return this.pool.end();
  }
}

/** Aplica o freio e registra as rotas marcadas com @Auditar(). Roda depois do guard (já sabe quem é). */
@Injectable()
export class AuditoriaInterceptor implements NestInterceptor {
  constructor(
    private readonly auditoria: AuditoriaService,
    private readonly reflector: Reflector,
  ) {}

  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const meta = this.reflector.get<{ acao: string; freio: boolean }>('auditar', ctx.getHandler());
    if (!meta) return next.handle();

    const req = ctx.switchToHttp().getRequest();
    const quem: Quem = req.usuario;
    const alvo: string | null = req.params?.id ?? null;
    const ip = ipReal(req.headers['x-forwarded-for'], req.socket?.remoteAddress);
    // C2: em rota de senha, o corpo NUNCA vai para o log — nem redigido.
    // (O campo se chama `atual`/`nova`, não `senha`, e já vazou senha em texto puro.)
    const ehRotaDeSenha = meta.acao === 'senha trocada';
    const detalhe = ehRotaDeSenha ? {} : { corpo: req.body && Object.keys(req.body).length ? req.body : undefined };

    if (meta.freio) {
      const motivo = decidirFreio(await this.auditoria.contagem(quem.id, alvo));
      if (motivo) {
        await this.auditoria.registrar(quem, meta.acao, alvo, 'bloqueado', { ...detalhe, motivo }, ip, true);
        throw new HttpException(motivo, HttpStatus.TOO_MANY_REQUESTS);
      }
    }

    return next.handle().pipe(
      tap({
        // Só o "antes/depois" da resposta (Wi-Fi); nunca a resposta inteira, que pode trazer senha temporária.
        next: (r: any) =>
          void this.auditoria.registrar(quem, meta.acao, alvo, 'ok', { ...detalhe, antes: r?.antes, depois: r?.depois }, ip, meta.freio),
        error: (e: Error) => void this.auditoria.registrar(quem, meta.acao, alvo, 'erro', { ...detalhe, erro: e.message }, ip, meta.freio),
      }),
    );
  }
}
