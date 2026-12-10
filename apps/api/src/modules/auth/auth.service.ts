import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { Pool } from 'pg';
import {
  conferirSenha,
  decidirSessao,
  ehHashScrypt,
  gerarHash,
  hashToken,
  novoToken,
  Perfil,
  precisaRehash,
  senhaFraca,
  SENHA_MINIMA,
  senhaTemporaria,
  SESSAO_HORAS,
  SESSAO_INATIVIDADE_MIN,
  TEMPORARIA_MINUTOS,
} from './auth-util';
import { viaFuncao } from '../lgpd/lgpd-util';

export interface Usuario {
  id: number;
  login: string;
  nome: string;
  perfil: Perfil;
  trocarSenha: boolean;
  senhaTemporariaExpiraEm?: string | null;
  senhaTemporariaUsadaEm?: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS usuarios (
  id serial PRIMARY KEY,
  login text UNIQUE NOT NULL,
  nome text NOT NULL,
  senha_hash text NOT NULL,
  perfil text NOT NULL CHECK (perfil IN ('leitura', 'escrita', 'admin')),
  ativo boolean NOT NULL DEFAULT true,
  trocar_senha boolean NOT NULL DEFAULT true,
  senha_temporaria_expira_em timestamptz,
  ultimo_login timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);
-- Bancos já criados antes desta coluna: adiciona sem derrubar nada.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS senha_temporaria_expira_em timestamptz;
-- Senha temporária de uso único (OWASP Forgot Password): marca o primeiro login com ela.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS senha_temporaria_usada_em timestamptz;
CREATE TABLE IF NOT EXISTS sessoes (
  token_hash text PRIMARY KEY,
  usuario_id int NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em timestamptz NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
-- Inatividade e rotação do token (sessão): bancos antigos ganham as colunas sem derrubar ninguém.
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS ultimo_uso timestamptz NOT NULL DEFAULT now();
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS girada_em timestamptz;
-- Família: o token do login e todos os que nasceram dele por rotação (o "Sair" e o reúso derrubam a família toda).
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS familia text NOT NULL DEFAULT gen_random_uuid()::text;
CREATE INDEX IF NOT EXISTS idx_sessoes_usuario ON sessoes(usuario_id);
CREATE INDEX IF NOT EXISTS idx_sessoes_familia ON sessoes(familia);
-- Histórico das últimas senhas (B6): impede reutilizar as 5 anteriores.
CREATE TABLE IF NOT EXISTS senhas_anteriores (
  id serial PRIMARY KEY,
  usuario_id int NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  senha_hash text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_senhas_anteriores_usuario ON senhas_anteriores(usuario_id, criado_em DESC);
-- Contagem de tentativas de login por login e por IP (M2): sobrevive a reinício.
CREATE TABLE IF NOT EXISTS tentativas_login (
  chave text PRIMARY KEY,
  falhas int NOT NULL DEFAULT 0,
  primeira_falha timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);`;

const CAMPOS = `u.id, u.login, u.nome, u.perfil, u.trocar_senha AS "trocarSenha", u.senha_temporaria_expira_em AS "senhaTemporariaExpiraEm", u.senha_temporaria_usada_em AS "senhaTemporariaUsadaEm"`;

/** Limite de tentativas (M2): 5 erros por login e 30 por IP em 15 minutos. */
const TENTATIVA_JANELA_MIN = 15;
const TENTATIVA_MAX_LOGIN = 5;
const TENTATIVA_MAX_IP = 30;
const ATRASO_MAX_MS = 8_000;
/**
 * Toda falha de login leva pelo menos isso. O custo do hash varia (hash antigo ~40 ms, novo ~250 ms,
 * login inexistente usa o novo); sem o piso, o tempo diria quais logins existem.
 */
const FALHA_TEMPO_MIN_MS = 600;
/** Sessão aberta com a senha temporária: só serve para trocar a senha e dura isso a partir do login. */
const SESSAO_TEMPORARIA_MIN = 30;

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthService.name);
  // Lê o env direto para o comando criar-usuario usar o mesmo serviço sem subir o Nest.
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 10_000 });
  private pronto?: Promise<void>;
  private hashFalso?: Promise<string>;

  /** Cria as tabelas na primeira chamada; se o banco estiver fora, tenta de novo na próxima. */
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
      .then(() => this.manutencaoSenhas())
      .catch((e) => {
        // Banco fora ou manutenção incompleta: tenta tudo de novo na próxima chamada.
        this.pronto = undefined;
        throw e;
      }));
  }

  /**
   * Conta a tentativa ANTES de conferir a senha e devolve o total na janela (atômico no banco).
   * Assim, requisições em paralelo não passam todas pela checagem antes de alguma falha ser gravada.
   * Se o banco falhar aqui, a tentativa é recusada (falha fechada).
   */
  private async reservarTentativa(chave: string): Promise<number> {
    const { rows } = await this.pool.query(
      `INSERT INTO tentativas_login (chave, falhas, primeira_falha, atualizado_em) VALUES ($1, 1, now(), now())
       ON CONFLICT (chave) DO UPDATE SET
         falhas = CASE WHEN tentativas_login.primeira_falha > now() - make_interval(mins => $2) THEN tentativas_login.falhas + 1 ELSE 1 END,
         primeira_falha = CASE WHEN tentativas_login.primeira_falha > now() - make_interval(mins => $2) THEN tentativas_login.primeira_falha ELSE now() END,
         atualizado_em = now()
       RETURNING falhas`,
      [chave, TENTATIVA_JANELA_MIN],
    );
    return Number(rows[0].falhas);
  }

  /** Devolve a tentativa reservada quando a senha estava certa (o IP não é punido por acerto). */
  private async devolverTentativa(chave: string): Promise<void> {
    await this.pool
      .query(`UPDATE tentativas_login SET falhas = GREATEST(falhas - 1, 0) WHERE chave = $1`, [chave])
      .catch(() => undefined);
  }

  private async limparFalhas(chave: string): Promise<void> {
    await this.pool.query(`DELETE FROM tentativas_login WHERE chave = $1`, [chave]).catch(() => undefined);
  }

  /** Hash de mentira para conferir quando o login não existe: mesmo custo, mesmo tempo. */
  private hashDeMentira() {
    return (this.hashFalso ??= gerarHash(novoToken()).catch((e) => {
      this.hashFalso = undefined; // não deixa uma falha rara virar 500 só para login inexistente
      throw e;
    }));
  }

  /**
   * Roda uma vez por processo, logo depois do schema (e de novo se falhar):
   * - confere que a migração 003 foi aplicada (sem a coluna, login e sessões quebrariam);
   * - item 1: senha em texto puro no banco vira hash;
   * - item 4: senha temporária pendente vale no máximo 1 hora, inclusive as antigas.
   */
  private async manutencaoSenhas() {
    const coluna = await this.pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'usuarios' AND column_name = 'senha_temporaria_usada_em'`,
    );
    if (!coluna.rowCount) {
      throw new Error('Falta a coluna usuarios.senha_temporaria_usada_em: rode docs/migrations/003-senha-temporaria-uso-unico.sql');
    }
    // Qualquer senha_hash que não seja um hash scrypt nosso é texto puro (ou lixo, como '' ou '!').
    // Senha guardada em texto puro já vazou para quem leu o banco ou um backup: não vale mais.
    // Vira o hash de um valor aleatório que ninguém conhece; o admin gera uma senha temporária.
    const { rows } = await this.pool.query(`SELECT id, login, senha_hash FROM usuarios WHERE senha_hash NOT LIKE 'scrypt$%'`);
    for (const r of rows) {
      if (ehHashScrypt(r.senha_hash)) continue;
      const { rowCount } = await this.pool.query(
        `UPDATE usuarios SET senha_hash = $2, trocar_senha = false, senha_temporaria_expira_em = NULL, senha_temporaria_usada_em = NULL
         WHERE id = $1 AND senha_hash IS NOT DISTINCT FROM $3`,
        [r.id, await gerarHash(novoToken()), r.senha_hash],
      );
      if (!rowCount) continue; // outra réplica já tratou
      await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [r.id]);
      this.logger.error(`Senha em texto puro encontrada para ${r.login}: invalidada. O administrador precisa gerar uma senha temporária (Equipe > nova senha).`);
    }
    // Histórico de senhas: o que não for hash não serve para comparar e não deve ficar guardado.
    await this.pool.query(`DELETE FROM senhas_anteriores WHERE senha_hash NOT LIKE 'scrypt$%'`);
    // Temporárias pendentes: no máximo 1 hora (as de antes desta versão valiam 24 h ou não venciam).
    await this.pool.query(
      `UPDATE usuarios SET senha_temporaria_expira_em = LEAST(COALESCE(senha_temporaria_expira_em, 'infinity'), now() + make_interval(mins => $1))
       WHERE trocar_senha AND (senha_temporaria_expira_em IS NULL OR senha_temporaria_expira_em > now() + make_interval(mins => $1))`,
      [TEMPORARIA_MINUTOS],
    );
    // Sessões abertas com temporária antes desta versão (12 h): no máximo 30 minutos daqui.
    await this.pool.query(
      `UPDATE sessoes s SET expira_em = now() + make_interval(mins => $1) FROM usuarios u
       WHERE u.id = s.usuario_id AND u.trocar_senha AND s.expira_em > now() + make_interval(mins => $1)`,
      [SESSAO_TEMPORARIA_MIN],
    );
  }

  /** Na subida: aplica a manutenção já (sem esperar o primeiro login) e prepara o hash de mentira. */
  async onModuleInit() {
    await this.hashDeMentira();
    try {
      await this.db();
    } catch (e) {
      const msg = (e as Error).message;
      // Migração 003 faltando: melhor não subir (o deploy sem queda mantém a versão anterior no ar).
      if (msg.includes('senha_temporaria_usada_em')) throw e;
      this.logger.error(`Manutenção de senhas na subida falhou, tenta de novo na próxima chamada: ${msg}`);
    }
  }

  /** Atraso progressivo (M2): 0s, 0s, 1s, 2s, 4s, 8s… conforme as falhas do login. */
  private atrasoProgressivo(falhas: number): number {
    if (falhas < 2) return 0;
    return Math.min(1000 * 2 ** (falhas - 2), ATRASO_MAX_MS);
  }

  async login(loginBruto: string, senha: string, ip?: string | null): Promise<{ token: string; usuario: Usuario }> {
    const login = loginBruto.trim().toLowerCase();
    await this.db();
    // M2: limite por IP (credential stuffing distribuído) e por login, no banco.
    // A tentativa é contada antes de conferir a senha (atômico), então rajadas em paralelo também param.
    // A mensagem é a mesma exista o login ou não.
    if (ip && (await this.reservarTentativa(`ip:${ip}`)) > TENTATIVA_MAX_IP) {
      throw new HttpException('Muitas tentativas a partir deste endereço. Aguarde 15 minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const inicio = Date.now();
    const falhasLogin = await this.reservarTentativa(`login:${login}`);
    if (falhasLogin > TENTATIVA_MAX_LOGIN) {
      throw new HttpException('Muitas tentativas erradas. Aguarde 15 minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const { rows } = await this.pool.query(`SELECT ${CAMPOS}, u.senha_hash FROM usuarios u WHERE u.login = $1 AND u.ativo`, [login]);
    const u = rows[0];
    // Sem usuário, confere contra um hash qualquer: a resposta leva o mesmo tempo e não revela quem existe.
    const ok = await conferirSenha(senha, u?.senha_hash ?? (await this.hashDeMentira()));
    if (!u || !ok) {
      this.logger.warn(`Login recusado: ${login}`);
      // Atraso progressivo: cada erro demora mais, sem travar a conta de vez; e nunca menos que o piso.
      // O total (hash + espera) é fixo a partir do início, então o custo do hash não aparece em nenhuma tentativa.
      const atraso = Math.max(this.atrasoProgressivo(falhasLogin), FALHA_TEMPO_MIN_MS) - (Date.now() - inicio);
      if (atraso > 0) await new Promise((r) => setTimeout(r, atraso));
      throw new UnauthorizedException('Usuário ou senha inválidos');
    }
    if (ip) await this.devolverTentativa(`ip:${ip}`);
    await this.limparFalhas(`login:${login}`); // senha certa: zera mesmo se a temporária for recusada abaixo
    const temporaria = u.trocarSenha;
    // Senha temporária (recuperação pelo admin): vale 1 hora e um único login.
    // Só chega aqui quem acertou a senha, então dizer o motivo não revela nada.
    if (temporaria && new Date(u.senhaTemporariaExpiraEm).getTime() < Date.now()) {
      throw new BadRequestException('Senha temporária vencida. Peça outra ao administrador.');
    }
    if (temporaria && u.senhaTemporariaUsadaEm) {
      throw new BadRequestException('Esta senha temporária já foi usada. Peça outra ao administrador.');
    }
    if (!temporaria && precisaRehash(u.senha_hash)) {
      // Hash antigo (parâmetros mais fracos): refaz com os atuais, já que temos a senha certa em mãos.
      await this.pool.query(`UPDATE usuarios SET senha_hash = $2 WHERE id = $1 AND senha_hash = $3`, [u.id, await gerarHash(senha), u.senha_hash]);
    }
    const token = novoToken();
    // Faxina: vencidas e paradas além do limite de inatividade (os girados ficam até o fim, para detectar reúso).
    await this.pool.query(`DELETE FROM sessoes WHERE expira_em < now() OR (girada_em IS NULL AND ultimo_uso < now() - make_interval(mins => $1))`, [SESSAO_INATIVIDADE_MIN]);
    // Marcar a temporária como usada e criar a sessão vão juntos: ou os dois, ou nenhum.
    const cx = await this.pool.connect();
    try {
      await cx.query('BEGIN');
      if (temporaria) {
        // Atômico: dois logins simultâneos com a mesma temporária, só um passa.
        // Também presa à senha que acabou de ser conferida e ainda válida: se o admin gerar outra temporária
        // no meio do caminho, a antiga não consome a nova (quem recebeu a nova ainda consegue entrar).
        const { rowCount } = await cx.query(
          `UPDATE usuarios SET senha_temporaria_usada_em = now()
           WHERE id = $1 AND senha_temporaria_usada_em IS NULL AND trocar_senha AND senha_hash = $2 AND senha_temporaria_expira_em > now()`,
          [u.id, u.senha_hash],
        );
        if (!rowCount) throw new BadRequestException('Esta senha temporária não vale mais. Peça outra ao administrador.');
      }
      // Sessão aberta com a temporária só serve para trocar a senha e dura 30 minutos a partir do login
      // (vida própria: quem entra no minuto 58 da temporária ainda tem tempo de trocar).
      await cx.query(
        `INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES ($1, $2, now() + make_interval(mins => $3))`,
        [hashToken(token), u.id, temporaria ? SESSAO_TEMPORARIA_MIN : SESSAO_HORAS * 60],
      );
      await cx.query('COMMIT');
    } catch (e) {
      await cx.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      cx.release();
    }
    await this.pool.query(`UPDATE usuarios SET ultimo_login = now() WHERE id = $1`, [u.id]);
    this.logger.log(`Login: ${login}`);
    delete u.senha_hash;
    return { token, usuario: u };
  }

  /**
   * Confere o token do cookie. Além do fim absoluto (12 h), derruba a sessão parada
   * há mais de SESSAO_INATIVIDADE_MIN e, a cada SESSAO_ROTACAO_MIN, troca o token por
   * um novo (devolvido em `novo`, para o guard gravar no cookie). O token antigo
   * segue valendo só SESSAO_GRACA_SEG, para não derrubar requisições em andamento.
   */
  async validar(token?: string): Promise<{ usuario: Usuario; novo?: { token: string; expiraEm: Date } } | null> {
    if (!token) return null;
    await this.db();
    const hash = hashToken(token);
    const { rows } = await this.pool.query(
      `SELECT ${CAMPOS}, s.criado_em AS "_criadoEm", s.ultimo_uso AS "_ultimoUso", s.girada_em AS "_giradaEm", s.expira_em AS "_expiraEm"
       FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
       WHERE s.token_hash = $1 AND s.expira_em > now() AND u.ativo`,
      [hash],
    );
    const r = rows[0];
    if (!r) return null;
    const { _criadoEm, _ultimoUso, _giradaEm, _expiraEm, ...usuario } = r;
    const decisao = decidirSessao({ criadoEm: _criadoEm, ultimoUso: _ultimoUso, giradaEm: _giradaEm, expiraEm: _expiraEm });

    if (decisao === 'reuso') {
      // Token já trocado voltando depois da graça: alguém tem uma cópia. Derruba a família inteira
      // (inclusive o token novo que nasceu dele), e a pessoa entra de novo.
      await this.pool.query(`DELETE FROM sessoes WHERE familia = (SELECT familia FROM sessoes WHERE token_hash = $1)`, [hash]);
      this.logger.warn(`Sessão derrubada: token antigo reutilizado após a rotação (usuário ${usuario.login})`);
      return null;
    }
    if (decisao === 'inativa') {
      await this.pool.query(`DELETE FROM sessoes WHERE token_hash = $1`, [hash]);
      return null;
    }
    if (decisao === 'girar') {
      // Um comando só (atômico): marca o antigo como girado e cria o novo na mesma família e com o
      // mesmo fim absoluto. Só uma requisição ganha; as simultâneas seguem com o antigo na graça.
      const novo = novoToken();
      const { rows: criada } = await this.pool.query(
        `WITH velho AS (
           UPDATE sessoes SET girada_em = now(), ultimo_uso = now()
           WHERE token_hash = $1 AND girada_em IS NULL
           RETURNING usuario_id, expira_em, familia
         )
         INSERT INTO sessoes (token_hash, usuario_id, expira_em, familia)
         SELECT $2, usuario_id, expira_em, familia FROM velho
         RETURNING expira_em`,
        [hash, hashToken(novo)],
      );
      if (criada[0]) return { usuario, novo: { token: novo, expiraEm: new Date(criada[0].expira_em) } };
    } else if (decisao === 'tocar') {
      await this.pool.query(`UPDATE sessoes SET ultimo_uso = now() WHERE token_hash = $1`, [hash]);
    }
    return { usuario };
  }

  async logout(token?: string) {
    if (!token) return;
    await this.db();
    // Apaga a família inteira: este token, os já girados que vieram antes e os que nasceram dele.
    // Uma cópia antiga (ou já girada por outra pessoa) não sobrevive ao "Sair".
    await this.pool.query(`DELETE FROM sessoes WHERE familia = (SELECT familia FROM sessoes WHERE token_hash = $1)`, [hashToken(token)]);
  }

  /** Troca a própria senha; gira a sessão atual, derruba as outras e registra o histórico (B2, B6). */
  async trocarSenha(usuario: Usuario, tokenAtual: string, atual: string, nova: string): Promise<{ token: string }> {
    if (nova.length < SENHA_MINIMA) throw new BadRequestException(`A senha nova precisa de ${SENHA_MINIMA} caracteres ou mais`);
    if (nova === atual) throw new BadRequestException('A senha nova precisa ser diferente da atual');
    const fraca = senhaFraca(nova, usuario.login);
    if (fraca) throw new BadRequestException(fraca);
    // A senha atual também tem limite de tentativas (mesmo contador do login): sessão roubada não vira força bruta.
    const chave = `senha:${usuario.id}`; // contador próprio: falhas no login público não travam a troca
    if ((await this.reservarTentativa(chave)) > TENTATIVA_MAX_LOGIN) {
      throw new HttpException('Muitas tentativas erradas. Aguarde 15 minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const { rows } = await this.pool.query(`SELECT senha_hash FROM usuarios WHERE id = $1`, [usuario.id]);
    if (!rows[0] || !(await conferirSenha(atual, rows[0].senha_hash))) throw new BadRequestException('Senha atual incorreta');
    await this.limparFalhas(chave);
    // B6: não vale reutilizar uma das 5 senhas anteriores.
    const anteriores = await this.pool.query(
      `SELECT senha_hash FROM senhas_anteriores WHERE usuario_id = $1 ORDER BY criado_em DESC LIMIT 5`,
      [usuario.id],
    );
    for (const a of anteriores.rows) {
      if (await conferirSenha(nova, a.senha_hash)) throw new BadRequestException('A senha nova não pode ser uma das 5 senhas anteriores');
    }
    await this.pool.query(`UPDATE usuarios SET senha_hash = $2, trocar_senha = false, senha_temporaria_expira_em = NULL, senha_temporaria_usada_em = NULL WHERE id = $1`, [usuario.id, await gerarHash(nova)]);
    await this.pool.query(`INSERT INTO senhas_anteriores (usuario_id, senha_hash) VALUES ($1, $2)`, [usuario.id, rows[0].senha_hash]);
    await this.pool.query(
      `DELETE FROM senhas_anteriores WHERE usuario_id = $1 AND id NOT IN (SELECT id FROM senhas_anteriores WHERE usuario_id = $1 ORDER BY criado_em DESC LIMIT 5)`,
      [usuario.id],
    );
    // Gira a sessão atual e derruba as outras: o token antigo não vale mais.
    const novo = novoToken();
    await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [usuario.id]);
    await this.pool.query(
      `INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES ($1, $2, now() + make_interval(hours => $3))`,
      [hashToken(novo), usuario.id, SESSAO_HORAS],
    );
    this.logger.log(`Senha trocada: ${usuario.login}`);
    return { token: novo };
  }

  /** Sessões ativas do usuário (B2): sem o token, só quando foi criada e até quando vale. */
  async listarSessoes(usuarioId: number) {
    await this.db();
    const { rows } = await this.pool.query(
      `SELECT criado_em AS "criadoEm", ultimo_uso AS "ultimoUso", expira_em AS "expiraEm" FROM sessoes
       WHERE usuario_id = $1 AND expira_em > now() AND girada_em IS NULL ORDER BY criado_em DESC`,
      [usuarioId],
    );
    return rows;
  }

  /** Encerra todas as sessões, menos a atual (B2). */
  async encerrarOutrasSessoes(usuarioId: number, tokenAtual: string): Promise<number> {
    await this.db();
    const { rowCount } = await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1 AND token_hash <> $2`, [usuarioId, hashToken(tokenAtual)]);
    return rowCount ?? 0;
  }

  /** Encerra todas as sessões do usuário, inclusive a atual (B2). */
  async encerrarTodasSessoes(usuarioId: number): Promise<number> {
    await this.db();
    const { rowCount } = await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [usuarioId]);
    return rowCount ?? 0;
  }

  /**
   * Exclusão de dados do titular (LGPD, art. 18, VI): anonimiza o usuário e os
   * registros de auditoria dele. O ztp_logs não tem vínculo com o usuário do
   * painel — some pelo expurgo automático de retenção (LgpdService). A ação em si é registrada em
   * auditoria pelo @Auditar do controller.
   */
  async excluirDadosTitular(alvoId: number, quem: Usuario) {
    if (alvoId === quem.id) throw new BadRequestException('Para excluir os seus próprios dados, peça a outro administrador');
    await this.db();
    const { rows } = await this.pool.query(`SELECT id, login FROM usuarios WHERE id = $1`, [alvoId]);
    if (!rows[0]) throw new NotFoundException('Usuário não encontrado');
    await this.pool.query(
      `UPDATE usuarios SET login = $2, nome = 'Titular excluído (LGPD)', senha_hash = $3, perfil = 'leitura', ativo = false, trocar_senha = false, senha_temporaria_expira_em = NULL, senha_temporaria_usada_em = NULL, ultimo_login = NULL WHERE id = $1`,
      [alvoId, `excluido-${alvoId}`, await gerarHash(novoToken())],
    );
    await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [alvoId]);
    await this.pool.query(`DELETE FROM senhas_anteriores WHERE usuario_id = $1`, [alvoId]);
    // Com a migração 005, o usuário da API só altera a auditoria por esta função.
    await viaFuncao(this.pool, 'citacs_anonimizar_usuario_auditoria', [alvoId], async () =>
      (await this.pool.query(`UPDATE auditoria SET login = 'titular excluído', ip = NULL, detalhe = NULL WHERE usuario_id = $1`, [alvoId])).rowCount ?? 0,
    );
    await this.pool.query(`DELETE FROM tentativas_login WHERE chave = $1`, [`login:${rows[0].login}`]);
    this.logger.log(`Dados do titular ${alvoId} excluídos (LGPD) por ${quem.login}`);
    return { excluido: true };
  }

  // --- gestão da equipe (só admin) ---

  async listar() {
    await this.db();
    const { rows } = await this.pool.query(
      `SELECT ${CAMPOS}, u.ativo, u.ultimo_login AS "ultimoLogin", u.criado_em AS "criadoEm" FROM usuarios u ORDER BY u.nome`,
    );
    return rows;
  }

  /** Cria (ou recria) o usuário com uma senha temporária, que a pessoa troca no primeiro acesso. */
  async criar(loginBruto: string, nome: string, perfil: Perfil, senha = senhaTemporaria()) {
    const login = loginBruto.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(login)) throw new BadRequestException('Login: 3 a 32 letras minúsculas, números, ponto, hífen ou _');
    await this.db();
    const { rows } = await this.pool.query(
      `INSERT INTO usuarios (login, nome, perfil, senha_hash, senha_temporaria_expira_em) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
       ON CONFLICT (login) DO NOTHING RETURNING id`,
      [login, nome.trim(), perfil, await gerarHash(senha), TEMPORARIA_MINUTOS],
    );
    if (!rows[0]) throw new BadRequestException(`O login ${login} já existe`);
    this.logger.log(`Usuário criado: ${login} (${perfil})`);
    return { id: rows[0].id as number, login, senhaTemporaria: senha, validaMinutos: TEMPORARIA_MINUTOS };
  }

  async alterar(alvoId: number, quem: Usuario, mudanca: { perfil?: Perfil; ativo?: boolean }) {
    if (alvoId === quem.id) throw new BadRequestException('Você não pode mudar o próprio perfil nem se desativar');
    const { rowCount } = await this.pool.query(
      `UPDATE usuarios SET perfil = COALESCE($2, perfil), ativo = COALESCE($3, ativo) WHERE id = $1`,
      [alvoId, mudanca.perfil ?? null, mudanca.ativo ?? null],
    );
    if (!rowCount) throw new NotFoundException('Usuário não encontrado');
    await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [alvoId]); // vale na hora
    this.logger.log(`Usuário ${alvoId} alterado por ${quem.login}: ${JSON.stringify(mudanca)}`);
  }

  async novaSenhaTemporaria(alvoId: number, quem: Usuario) {
    if (alvoId === quem.id) throw new BadRequestException('Para a sua senha, use "Trocar senha"');
    const senha = senhaTemporaria();
    // A temporária vale 1 hora e um único login (OWASP Forgot Password); depois o login recusa e pede outra.
    const { rowCount } = await this.pool.query(
      `UPDATE usuarios SET senha_hash = $2, trocar_senha = true, senha_temporaria_expira_em = now() + make_interval(mins => $3), senha_temporaria_usada_em = NULL WHERE id = $1`,
      [alvoId, await gerarHash(senha), TEMPORARIA_MINUTOS],
    );
    if (!rowCount) throw new NotFoundException('Usuário não encontrado');
    await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [alvoId]);
    this.logger.log(`Senha temporária gerada para ${alvoId} por ${quem.login}`);
    // A tentativa antiga do login não deve travar quem vai entrar com a temporária nova.
    const alvo = await this.pool.query(`SELECT login FROM usuarios WHERE id = $1`, [alvoId]);
    if (alvo.rows[0]) await this.limparFalhas(`login:${alvo.rows[0].login}`);
    await this.limparFalhas(`senha:${alvoId}`);
    return { senhaTemporaria: senha, validaMinutos: TEMPORARIA_MINUTOS };
  }

  /** Só para o comando criar-usuario: o primeiro admin escolhe a própria senha. */
  async criarComSenha(login: string, nome: string, perfil: Perfil, senha: string) {
    if (senha.length < SENHA_MINIMA) throw new BadRequestException(`A senha precisa de ${SENHA_MINIMA} caracteres ou mais`);
    const fraca = senhaFraca(senha, login);
    if (fraca) throw new BadRequestException(fraca);
    const r = await this.criar(login, nome, perfil, senha);
    await this.pool.query(`UPDATE usuarios SET trocar_senha = false, senha_temporaria_expira_em = NULL, senha_temporaria_usada_em = NULL WHERE id = $1`, [r.id]);
    return r.login;
  }

  onModuleDestroy() {
    return this.pool.end();
  }
}
