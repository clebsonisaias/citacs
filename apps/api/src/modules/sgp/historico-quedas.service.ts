import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import type { CausaQuedaOnu, ResumoQuedasOnu } from '@citacs/shared';
import { QuedaRegistrada, REGRAS_QUEDAS, resumirQuedas } from './quedas-repetidas';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS onu_quedas (
  id bigserial PRIMARY KEY,
  onu_id text NOT NULL,
  quando timestamptz NOT NULL,
  hora_da_olt boolean NOT NULL,
  causa text NOT NULL,
  motivo text,
  olt text,
  slot int,
  pon int,
  cto text,
  login text,
  cliente text
);
CREATE INDEX IF NOT EXISTS onu_quedas_onu ON onu_quedas (onu_id, quando DESC);
CREATE INDEX IF NOT EXISTS onu_quedas_quando ON onu_quedas (quando DESC);`;

export interface NovaQueda {
  onuId: string | number;
  /** Hora da queda informada pela OLT (ISO). Sem ela, usa a hora em que a queda foi vista. */
  quandoOlt?: string | null;
  causa: CausaQuedaOnu;
  motivo?: string | null;
  olt?: string | null;
  slot?: number | null;
  pon?: number | null;
  cto?: string | null;
  login?: string | null;
  cliente?: string | null;
}

export interface OnuComQuedasRepetidas {
  onuId: string;
  resumo: ResumoQuedasOnu;
  olt: string | null;
  slot: number | null;
  pon: number | null;
  cto: string | null;
  login: string | null;
  cliente: string | null;
}

const chavePon = (r: { olt: string | null; slot: number | null; pon: number | null }) => `${r.olt || 'OLT'}__${r.slot ?? 0}__${r.pon ?? 0}`;

/**
 * Histórico de quedas das ONUs. A OLT só guarda a última queda de cada ONU, então
 * o ACS anota cada queda que vê para descobrir quem cai várias vezes.
 * Sem DATABASE_URL, fica desligado e nunca derruba quem chama.
 */
@Injectable()
export class HistoricoQuedasService implements OnModuleDestroy {
  private readonly logger = new Logger(HistoricoQuedasService.name);
  private readonly pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 3 }) : null;
  private pronto?: Promise<void>;

  get ativo() {
    return !!this.pool;
  }

  private db() {
    return (this.pronto ??= this.pool!.query(SCHEMA).then(
      () => undefined,
      (e) => {
        this.pronto = undefined;
        throw e;
      },
    ));
  }

  /**
   * Anota uma queda sem repetir: com a hora da OLT, ignora se já houver uma de 3 min antes a 15 min depois
   * (a anotada com hora aproximada fica um pouco depois da real); sem a hora da OLT, ignora se já houver
   * uma nas últimas 2 horas.
   */
  async registrar(q: NovaQueda): Promise<void> {
    if (!this.pool || q.onuId == null || q.onuId === '') return;
    const horaOlt = q.quandoOlt && Number.isFinite(Date.parse(q.quandoOlt)) ? new Date(q.quandoOlt) : null;
    const quando = horaOlt ?? new Date();
    const folgaMin = horaOlt ? 3 : 120;
    try {
      await this.db();
      await this.pool.query(
        `INSERT INTO onu_quedas (onu_id, quando, hora_da_olt, causa, motivo, olt, slot, pon, cto, login, cliente)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
         WHERE NOT EXISTS (
           SELECT 1 FROM onu_quedas
           WHERE onu_id = $1 AND quando BETWEEN $2::timestamptz - make_interval(mins => $12) AND $2::timestamptz + make_interval(mins => 15)
         )`,
        [String(q.onuId), quando.toISOString(), !!horaOlt, q.causa, q.motivo ?? null, q.olt ?? null, q.slot ?? null, q.pon ?? null, q.cto ?? null, q.login ?? null, q.cliente ?? null, folgaMin],
      );
    } catch (e) {
      this.logger.warn(`Falha ao anotar queda da ONU ${q.onuId}: ${(e as Error).message}`);
    }
  }

  private async carregar(dias: number) {
    await this.db();
    const { rows } = await this.pool!.query(
      `SELECT onu_id, quando, causa, olt, slot, pon, cto, login, cliente FROM onu_quedas WHERE quando > now() - make_interval(days => $1)`,
      [dias],
    );
    return rows as Array<{ onu_id: string; quando: Date; causa: CausaQuedaOnu; olt: string | null; slot: number | null; pon: number | null; cto: string | null; login: string | null; cliente: string | null }>;
  }

  private paraAnalise(rows: Awaited<ReturnType<HistoricoQuedasService['carregar']>>): QuedaRegistrada[] {
    return rows.map((r) => ({ onuId: r.onu_id, quando: new Date(r.quando).getTime(), causa: r.causa, chavePon: chavePon(r) }));
  }

  /** ONUs que caem sozinhas várias vezes (problema na casa do cliente). */
  async onusComQuedasRepetidas(): Promise<OnuComQuedasRepetidas[]> {
    if (!this.pool) return [];
    try {
      const rows = await this.carregar(REGRAS_QUEDAS.janelaDias);
      const resumos = resumirQuedas(this.paraAnalise(rows), Date.now());
      const ultimaLinha = new Map<string, (typeof rows)[number]>();
      for (const r of rows) {
        const atual = ultimaLinha.get(r.onu_id);
        if (!atual || new Date(r.quando) > new Date(atual.quando)) ultimaLinha.set(r.onu_id, r);
      }
      return [...resumos.entries()]
        .filter(([, r]) => r.repetida)
        .map(([onuId, resumo]) => {
          const l = ultimaLinha.get(onuId)!;
          return { onuId, resumo, olt: l.olt, slot: l.slot, pon: l.pon, cto: l.cto, login: l.login, cliente: l.cliente };
        })
        .sort((a, b) => b.resumo.isoladas - a.resumo.isoladas);
    } catch (e) {
      this.logger.warn(`Histórico de quedas indisponível: ${(e as Error).message}`);
      return [];
    }
  }

  /** Quedas recentes de uma ONU, comparadas com as dos vizinhos da mesma PON. */
  async resumoDaOnu(onuId: string | number): Promise<ResumoQuedasOnu | null> {
    if (!this.pool || onuId == null || onuId === '') return null;
    try {
      const rows = await this.carregar(REGRAS_QUEDAS.janelaDias);
      const minha = rows.find((r) => r.onu_id === String(onuId));
      if (!minha) return null;
      const daPon = rows.filter((r) => chavePon(r) === chavePon(minha));
      return resumirQuedas(this.paraAnalise(daPon), Date.now()).get(String(onuId)) ?? null;
    } catch (e) {
      this.logger.debug(`Resumo de quedas da ONU ${onuId} indisponível: ${(e as Error).message}`);
      return null;
    }
  }

  /** Apaga o que já passou da janela de análise com folga. */
  async limparAntigas(dias = 60): Promise<void> {
    if (!this.pool) return;
    try {
      await this.db();
      await this.pool.query(`DELETE FROM onu_quedas WHERE quando < now() - make_interval(days => $1)`, [dias]);
    } catch (e) {
      this.logger.debug(`Limpeza do histórico de quedas falhou: ${(e as Error).message}`);
    }
  }

  async onModuleDestroy() {
    await this.pool?.end().catch(() => undefined);
  }
}
