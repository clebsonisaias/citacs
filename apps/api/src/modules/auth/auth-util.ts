import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export type Perfil = 'leitura' | 'escrita' | 'admin';
export const PERFIS: Perfil[] = ['leitura', 'escrita', 'admin'];
export const COOKIE = 'citacs_sessao';
export const SESSAO_HORAS = 12;
/** Sem uso por este tempo, a sessão cai (OWASP: expiração por inatividade). */
export const SESSAO_INATIVIDADE_MIN = Math.max(Number(process.env.SESSAO_INATIVIDADE_MIN) || 60, 5);
/** De quanto em quanto tempo o token da sessão é trocado por um novo (rotação). */
export const SESSAO_ROTACAO_MIN = Math.max(Number(process.env.SESSAO_ROTACAO_MIN) || 30, 5);
/** Depois de girar, o token antigo ainda vale este tempo (requisições que já estavam no ar). */
export const SESSAO_GRACA_SEG = 60;
/** Não grava "último uso" a cada requisição: no máximo uma vez por minuto. */
const TOQUE_MS = 60_000;

/** Atributos do cookie de sessão: os mesmos ao criar, girar e apagar (senão o navegador guarda dois). */
export function opcoesCookie(maxAgeMs?: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict' as const,
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: Math.max(maxAgeMs, 0) } : {}),
  };
}

export interface EstadoSessao {
  criadoEm: Date; // quando ESTE token foi emitido
  ultimoUso: Date;
  giradaEm: Date | null; // já foi trocado por outro (está no período de graça)
  expiraEm: Date; // fim absoluto (12 h desde o login, não renova)
}

/**
 * O que fazer com uma sessão nesta requisição:
 * - `reuso`: token já girado apresentado depois da graça (cópia roubada ou repetida),
 *   derruba a família inteira (o token antigo e todos os que vieram dele);
 * - `inativa`: passou do limite sem uso, derruba;
 * - `girar`: token velho o bastante, emite um novo (o antigo vale só a graça);
 * - `tocar`: só atualiza o último uso;
 * - `ok`: nada a gravar.
 */
export function decidirSessao(s: EstadoSessao, agora = Date.now()): 'reuso' | 'inativa' | 'girar' | 'tocar' | 'ok' {
  if (s.giradaEm && agora - s.giradaEm.getTime() > SESSAO_GRACA_SEG * 1000) return 'reuso';
  if (agora - s.ultimoUso.getTime() > SESSAO_INATIVIDADE_MIN * 60_000) return 'inativa';
  // Faltando menos que a graça para o fim absoluto, não adianta girar.
  if (!s.giradaEm && agora - s.criadoEm.getTime() >= SESSAO_ROTACAO_MIN * 60_000 && s.expiraEm.getTime() - agora > SESSAO_GRACA_SEG * 1000) {
    return 'girar';
  }
  return agora - s.ultimoUso.getTime() >= TOQUE_MS ? 'tocar' : 'ok';
}
export const SENHA_MINIMA = 12;

/**
 * Parâmetros do scrypt (OWASP Password Storage Cheat Sheet): N=2^15, r=8, p=3
 * (~32 MiB por hash, sem dependência nativa). O padrão antigo do Node
 * (N=2^14, r=8, p=1) fica abaixo do mínimo da OWASP; hashes nesse formato
 * ainda conferem e são refeitos no próximo login certo (ver precisaRehash).
 */
const SCRYPT = { ln: 15, r: 8, p: 3 };
const LEGADO = { ln: 14, r: 8, p: 1 };
const TAMANHO = 64;

const scryptAsync = (senha: string, salt: Buffer, ln: number, r: number, p: number) =>
  new Promise<Buffer>((ok, erro) =>
    scrypt(senha, salt, TAMANHO, { N: 2 ** ln, r, p, maxmem: 256 * 2 ** ln * r }, (e, h) => (e ? erro(e) : ok(h))),
  );

/** Formato: `scrypt$ln=15,r=8,p=3$<salt base64>$<hash base64>` (legado: `scrypt$<salt>$<hash>`). */
export async function gerarHash(senha: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(senha, salt, SCRYPT.ln, SCRYPT.r, SCRYPT.p);
  return `scrypt$ln=${SCRYPT.ln},r=${SCRYPT.r},p=${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** Lê os parâmetros do hash guardado; null se não for um hash scrypt válido. */
function lerHash(guardado: string): { ln: number; r: number; p: number; salt: string; hash: string } | null {
  const partes = (guardado ?? '').split('$');
  if (partes[0] !== 'scrypt') return null;
  if (partes.length === 3) return { ...LEGADO, salt: partes[1], hash: partes[2] };
  if (partes.length !== 4) return null;
  const m = /^ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})$/.exec(partes[1]);
  if (!m) return null;
  const [ln, r, p] = [+m[1], +m[2], +m[3]];
  // Teto para um hash adulterado no banco não virar negação de serviço.
  if (ln < 10 || ln > 16 || r < 1 || r > 8 || p < 1 || p > 4) return null;
  return { ln, r, p, salt: partes[2], hash: partes[3] };
}

export async function conferirSenha(senha: string, guardado: string): Promise<boolean> {
  const h = lerHash(guardado);
  if (!h || !h.salt || !h.hash) return false;
  const esperado = Buffer.from(h.hash, 'base64');
  if (esperado.length !== TAMANHO) return false;
  return timingSafeEqual(await scryptAsync(senha, Buffer.from(h.salt, 'base64'), h.ln, h.r, h.p), esperado);
}

/** O hash guardado usa parâmetros mais fracos que os atuais: refazer no próximo login certo. */
export function precisaRehash(guardado: string): boolean {
  const h = lerHash(guardado);
  return !h || h.ln < SCRYPT.ln || h.r < SCRYPT.r || h.p < SCRYPT.p;
}

/** Parece um hash nosso? Se não, é senha em texto puro (ou lixo) e precisa ser migrada. */
export const ehHashScrypt = (guardado: string) => lerHash(guardado) !== null;

/** Senha temporária (recuperação pelo administrador): vale 1 hora e um único login (OWASP Forgot Password). */
export const TEMPORARIA_MINUTOS = 60;

/** Token da sessão vai só no cookie; o banco guarda o sha256 dele. */
export const novoToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const senhaTemporaria = () => randomBytes(12).toString('base64url');

export function lerCookie(header: string | undefined, nome: string): string | undefined {
  for (const parte of (header ?? '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return undefined;
}

/** admin faz tudo; escrita altera roteador; leitura só olha. */
export function podeEscrever(perfil: Perfil) {
  return perfil === 'escrita' || perfil === 'admin';
}

/**
 * Senhas mais usadas (B6, OWASP): trocar para uma delas é recusado.
 * Lista curta das mais comuns + variações locais; não é exaustiva, é um piso.
 */
const SENHAS_COMUNS = new Set([
  '123456', '123456789', '12345678', '12345', '1234567', '1234567890', '123123', '111111',
  '1234', '000000', '12345678910', 'abc123', '123321', 'password', 'password1', 'senha',
  'senha123', 'senha1234', 'senha12345', '123senha', 'qwerty', 'qwerty123', 'qwertyuiop',
  '1q2w3e4r', '1qaz2wsx', 'qazwsx', 'asdfgh', 'zxcvbn', '123qwe', 'qwe123', '1234abcd',
  '123456a', 'a123456', 'a123456789', 'abcdef', 'abcdefg', 'admin', 'admin123', 'letmein',
  'welcome', 'monkey', 'dragon', 'master', 'sunshine', 'princess', 'football', 'iloveyou',
  'trustno1', '123654', '654321', '159753', '159357', '102030', '112233', '121212', '777777',
  '555555', '999999', '888888', '666666', '444444', '333333', '222222', '00000000', '123456789a',
  '696969', '12121212', '101010', '202020', '303030', '121314', '123123123', '987654', '567890',
  '012345', '0123456789', '11223344', 'aaaaaa', '10203040', '010203', '987654321', '1234567891',
  'mudarsenha', 'trocarsenha', 'citacs', 'maxxi', 'netgo', 'citmax', 'brasil', 'brasil123',
  'flamengo', 'corinthians', 'palmeiras', 'saopaulo', 'deus', 'jesus', 'deus123',
]);

/**
 * Devolve o motivo da recusa, ou null se a senha passa. Usado na troca e na
 * criação com senha escolhida. Não substitui o mínimo de 12 caracteres.
 */
export function senhaFraca(senha: string, login?: string): string | null {
  const s = senha.toLowerCase();
  if (SENHAS_COMUNS.has(s)) return 'Essa senha está entre as mais usadas. Escolha outra, mais difícil de adivinhar.';
  if (login && s.includes(login.toLowerCase())) return 'A senha não pode conter o seu login.';
  if (/^(.)\1+$/.test(senha)) return 'A senha não pode ser um único caractere repetido.';
  if (/^(123456789|987654321|0123456789|abcdefgh|qwertyuiop)$/.test(s)) return 'Essa senha é uma sequência óbvia. Escolha outra.';
  return null;
}

/**
 * Trava um login depois de `max` senhas erradas dentro da janela.
 * ponytail: memória do processo (a API roda em 1 instância); vai para o Redis se escalar.
 */
export class Tentativas {
  private falhas = new Map<string, { n: number; desde: number }>();
  max: number;
  janelaMs: number;

  constructor(max = 5, janelaMs = 15 * 60_000) {
    this.max = max;
    this.janelaMs = janelaMs;
  }

  bloqueado(chave: string, agora = Date.now()): boolean {
    const f = this.falhas.get(chave);
    if (!f) return false;
    if (agora - f.desde > this.janelaMs) {
      this.falhas.delete(chave);
      return false;
    }
    return f.n >= this.max;
  }

  falhou(chave: string, agora = Date.now()) {
    if (this.falhas.size > 10_000) this.falhas.clear(); // ninguém enche a memória com logins inventados
    const f = this.falhas.get(chave);
    if (!f || agora - f.desde > this.janelaMs) this.falhas.set(chave, { n: 1, desde: agora });
    else f.n++;
  }

  limpar(chave: string) {
    this.falhas.delete(chave);
  }
}
