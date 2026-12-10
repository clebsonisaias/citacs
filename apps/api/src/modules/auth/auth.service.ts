import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { Pool } from 'pg';
import { conferirSenha, gerarHash, hashToken, novoToken, Perfil, senhaFraca, SENHA_MINIMA, senhaTemporaria, SESSAO_HORAS } from './auth-util';
import { viaFuncao } from '../lgpd/lgpd-util';

export interface Usuario {
  id: number;
  login: string;
  nome: string;
  perfil: Perfil;
  trocarSenha: boolean;
  senhaTemporariaExpiraEm?: string | null;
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
CREATE TABLE IF NOT EXISTS sessoes (
  token_hash text PRIMARY KEY,
  usuario_id int NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em timestamptz NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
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

const CAMPOS = `u.id, u.login, u.nome, u.perfil, u.trocar_senha AS "trocarSenha", u.senha_temporaria_expira_em AS "senhaTemporariaExpiraEm"`;

/** Limite de tentativas (M2): 5 erros por login e 30 por IP em 15 minutos. */
const TENTATIVA_JANELA_MIN = 15;
const TENTATIVA_MAX_LOGIN = 5;
const TENTATIVA_MAX_IP = 30;
const ATRASO_MAX_MS = 8_000;

@Injectable()
export class AuthService implements OnModuleDestroy {
  private readonly logger = new Logger(AuthService.name);
  // Lê o env direto para o comando criar-usuario usar o mesmo serviço sem subir o Nest.
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
  private pronto?: Promise<void>;
  private hashFalso?: Promise<string>;

  /** Cria as tabelas na primeira chamada; se o banco estiver fora, tenta de novo na próxima. */
  private db() {
    return (this.pronto ??= this.pool.query(SCHEMA).then(
      () => undefined,
      (e) => {
        this.pronto = undefined;
        // Usuário só DML (M5): sem permissão de DDL, as tabelas já existem por migration.
        if (/permission denied|insufficient privilege|must be owner/i.test((e as Error).message)) {
          this.logger.warn('Sem permissão de DDL no banco — assumindo tabelas criadas por migration (M5).');
          return undefined;
        }
        throw e;
      },
    ));
  }

  /** Quantas falhas (login ou IP) dentro da janela atual. */
  private async contarFalhas(chave: string): Promise<number> {
    const { rows } = await this.pool.query(
      `SELECT falhas FROM tentativas_login WHERE chave = $1 AND primeira_falha > now() - make_interval(mins => $2)`,
      [chave, TENTATIVA_JANELA_MIN],
    );
    return rows[0] ? Number(rows[0].falhas) : 0;
  }

  private async registrarFalha(chave: string): Promise<void> {
    await this.pool
      .query(
        `INSERT INTO tentativas_login (chave, falhas, primeira_falha, atualizado_em) VALUES ($1, 1, now(), now())
         ON CONFLICT (chave) DO UPDATE SET
           falhas = CASE WHEN tentativas_login.primeira_falha > now() - make_interval(mins => $2) THEN tentativas_login.falhas + 1 ELSE 1 END,
           primeira_falha = CASE WHEN tentativas_login.primeira_falha > now() - make_interval(mins => $2) THEN tentativas_login.primeira_falha ELSE now() END,
           atualizado_em = now()`,
        [chave, TENTATIVA_JANELA_MIN],
      )
      .catch((e) => this.logger.warn(`Falha ao registrar tentativa ${chave}: ${(e as Error).message}`));
  }

  private async limparFalhas(chave: string): Promise<void> {
    await this.pool.query(`DELETE FROM tentativas_login WHERE chave = $1`, [chave]).catch(() => undefined);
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
    if (ip && (await this.contarFalhas(`ip:${ip}`)) >= TENTATIVA_MAX_IP) {
      throw new HttpException('Muitas tentativas a partir deste endereço. Aguarde 15 minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }
    if ((await this.contarFalhas(`login:${login}`)) >= TENTATIVA_MAX_LOGIN) {
      throw new HttpException('Muitas tentativas erradas. Aguarde 15 minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const { rows } = await this.pool.query(`SELECT ${CAMPOS}, u.senha_hash FROM usuarios u WHERE u.login = $1 AND u.ativo`, [login]);
    const u = rows[0];
    // Sem usuário, confere contra um hash qualquer: a resposta leva o mesmo tempo e não revela quem existe.
    const ok = await conferirSenha(senha, u?.senha_hash ?? (await (this.hashFalso ??= gerarHash('nao-existe'))));
    if (!u || !ok) {
      await this.registrarFalha(`login:${login}`);
      if (ip) await this.registrarFalha(`ip:${ip}`);
      this.logger.warn(`Login recusado: ${login}`);
      // Atraso progressivo: cada erro demora mais, sem travar a conta de vez.
      const atraso = this.atrasoProgressivo(await this.contarFalhas(`login:${login}`));
      if (atraso) await new Promise((r) => setTimeout(r, atraso));
      throw new UnauthorizedException('Usuário ou senha inválidos');
    }
    // M3: senha temporária vencida não entra — pede outra ao administrador.
    if (u.trocarSenha && u.senhaTemporariaExpiraEm && new Date(u.senhaTemporariaExpiraEm).getTime() < Date.now()) {
      throw new BadRequestException('Senha temporária vencida. Peça outra ao administrador.');
    }
    await this.limparFalhas(`login:${login}`);
    const token = novoToken();
    await this.pool.query(`DELETE FROM sessoes WHERE expira_em < now()`);
    await this.pool.query(
      `INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES ($1, $2, now() + make_interval(hours => $3))`,
      [hashToken(token), u.id, SESSAO_HORAS],
    );
    await this.pool.query(`UPDATE usuarios SET ultimo_login = now() WHERE id = $1`, [u.id]);
    this.logger.log(`Login: ${login}`);
    delete u.senha_hash;
    return { token, usuario: u };
  }

  async validar(token?: string): Promise<Usuario | null> {
    if (!token) return null;
    await this.db();
    const { rows } = await this.pool.query(
      `SELECT ${CAMPOS} FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
       WHERE s.token_hash = $1 AND s.expira_em > now() AND u.ativo`,
      [hashToken(token)],
    );
    return rows[0] ?? null;
  }

  async logout(token?: string) {
    if (!token) return;
    await this.db();
    await this.pool.query(`DELETE FROM sessoes WHERE token_hash = $1`, [hashToken(token)]);
  }

  /** Troca a própria senha; gira a sessão atual, derruba as outras e registra o histórico (B2, B6). */
  async trocarSenha(usuario: Usuario, tokenAtual: string, atual: string, nova: string): Promise<{ token: string }> {
    if (nova.length < SENHA_MINIMA) throw new BadRequestException(`A senha nova precisa de ${SENHA_MINIMA} caracteres ou mais`);
    if (nova === atual) throw new BadRequestException('A senha nova precisa ser diferente da atual');
    const fraca = senhaFraca(nova, usuario.login);
    if (fraca) throw new BadRequestException(fraca);
    const { rows } = await this.pool.query(`SELECT senha_hash FROM usuarios WHERE id = $1`, [usuario.id]);
    if (!rows[0] || !(await conferirSenha(atual, rows[0].senha_hash))) throw new BadRequestException('Senha atual incorreta');
    // B6: não vale reutilizar uma das 5 senhas anteriores.
    const anteriores = await this.pool.query(
      `SELECT senha_hash FROM senhas_anteriores WHERE usuario_id = $1 ORDER BY criado_em DESC LIMIT 5`,
      [usuario.id],
    );
    for (const a of anteriores.rows) {
      if (await conferirSenha(nova, a.senha_hash)) throw new BadRequestException('A senha nova não pode ser uma das 5 senhas anteriores');
    }
    await this.pool.query(`UPDATE usuarios SET senha_hash = $2, trocar_senha = false, senha_temporaria_expira_em = NULL WHERE id = $1`, [usuario.id, await gerarHash(nova)]);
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
      `SELECT criado_em AS "criadoEm", expira_em AS "expiraEm" FROM sessoes WHERE usuario_id = $1 AND expira_em > now() ORDER BY criado_em DESC`,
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
      `UPDATE usuarios SET login = $2, nome = 'Titular excluído (LGPD)', senha_hash = $3, perfil = 'leitura', ativo = false, trocar_senha = false, senha_temporaria_expira_em = NULL, ultimo_login = NULL WHERE id = $1`,
      [alvoId, `excluido-${alvoId}`, await gerarHash(novoToken())],
    );
    await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [alvoId]);
    await this.pool.query(`DELETE FROM senhas_anteriores WHERE usuario_id = $1`, [alvoId]);
    // Com a migração 003, o usuário da API só altera a auditoria por esta função.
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
      `INSERT INTO usuarios (login, nome, perfil, senha_hash, senha_temporaria_expira_em) VALUES ($1, $2, $3, $4, now() + interval '24 hours')
       ON CONFLICT (login) DO NOTHING RETURNING id`,
      [login, nome.trim(), perfil, await gerarHash(senha)],
    );
    if (!rows[0]) throw new BadRequestException(`O login ${login} já existe`);
    this.logger.log(`Usuário criado: ${login} (${perfil})`);
    return { id: rows[0].id as number, login, senhaTemporaria: senha };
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
    // M3: a temporária vale 24 horas; depois disso o login recusa e pede outra.
    const { rowCount } = await this.pool.query(
      `UPDATE usuarios SET senha_hash = $2, trocar_senha = true, senha_temporaria_expira_em = now() + interval '24 hours' WHERE id = $1`,
      [alvoId, await gerarHash(senha)],
    );
    if (!rowCount) throw new NotFoundException('Usuário não encontrado');
    await this.pool.query(`DELETE FROM sessoes WHERE usuario_id = $1`, [alvoId]);
    this.logger.log(`Senha temporária gerada para ${alvoId} por ${quem.login}`);
    return { senhaTemporaria: senha };
  }

  /** Só para o comando criar-usuario: o primeiro admin escolhe a própria senha. */
  async criarComSenha(login: string, nome: string, perfil: Perfil, senha: string) {
    if (senha.length < SENHA_MINIMA) throw new BadRequestException(`A senha precisa de ${SENHA_MINIMA} caracteres ou mais`);
    const fraca = senhaFraca(senha, login);
    if (fraca) throw new BadRequestException(fraca);
    const r = await this.criar(login, nome, perfil, senha);
    await this.pool.query(`UPDATE usuarios SET trocar_senha = false, senha_temporaria_expira_em = NULL WHERE id = $1`, [r.id]);
    return r.login;
  }

  onModuleDestroy() {
    return this.pool.end();
  }
}
