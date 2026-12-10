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
  return 'sha256:' + createHash('sha256').update(login.trim().toLowerCase()).digest('hex').slice(0, 16);
}

/** Erro do Postgres "função não existe" (migração 005 ainda não aplicada). */
export const semFuncao = (e: unknown) => (e as { code?: string })?.code === '42883';
/** Erro do Postgres "tabela não existe" (ztp_logs nasce na 1ª chamada do ZTP). */
export const semTabela = (e: unknown) => (e as { code?: string })?.code === '42P01';

/** Escapa o login para usar numa expressão regular do Postgres. */
export const escaparRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

/** Regex (Postgres, já em minúsculas) do login como palavra inteira dentro de um texto. */
export const regexLogin = (login: string) => `(^|[^a-z0-9._@-])${escaparRegex(login.trim().toLowerCase())}($|[^a-z0-9._@-])`;

/** Máximo de linhas da auditoria que um pedido de exclusão pode anonimizar. */
export const LIMITE_ANONIMIZAR = 500;
