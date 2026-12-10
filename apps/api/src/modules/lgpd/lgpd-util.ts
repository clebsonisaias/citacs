import { createHash } from 'node:crypto';

/** Dias de retenção dos registros (auditoria e ztp_logs). Entre 30 e 3650; padrão 180. */
export function diasRetencao(valor: string | undefined): number {
  const n = Number(valor);
  if (!valor || !Number.isFinite(n)) return 180;
  return Math.min(Math.max(Math.trunc(n), 30), 3650);
}

/**
 * Login PPPoE do titular, conferido antes de ir ao banco. Exige um login
 * inteiro (3 a 64 caracteres sem espaço): nunca um pedaço que pegue vários clientes.
 */
export function loginTitular(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const s = valor.trim();
  return /^[^\s%*]{3,64}$/.test(s) ? s : null;
}

/** O registro do pedido não guarda o login de novo: só um resumo para conferência. */
export function resumoLogin(login: string): string {
  return 'sha256:' + createHash('sha256').update(login).digest('hex').slice(0, 16);
}

/** Erro do Postgres "função não existe" (migração 005 ainda não aplicada). */
export const semFuncao = (e: unknown) => (e as { code?: string })?.code === '42883';

interface Consulta {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

/**
 * Chama a função citacs_* da migração 005 (que devolve quantas linhas mexeu).
 * Se ela ainda não existe no banco, roda o SQL direto, como antes.
 */
export async function viaFuncao(pool: Consulta, funcao: string, params: unknown[], direto: () => Promise<number>): Promise<number> {
  const marcas = params.map((_, i) => `$${i + 1}`).join(', ');
  try {
    const { rows } = await pool.query(`SELECT ${funcao}(${marcas}) AS n`, params);
    return Number(rows[0]?.n ?? 0);
  } catch (e) {
    if (!semFuncao(e)) throw e;
    return direto();
  }
}
