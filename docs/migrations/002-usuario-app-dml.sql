-- 002 — Usuário de aplicação só DML (M5): menor privilégio no banco
-- Banco: citacs (PostgreSQL 16). Rodar com o usuário administrador do banco.
-- ATENÇÃO: rode a 001 antes. Depois de aplicar, troque o DATABASE_URL da API
-- para o usuário `citacs_app` (senha definida abaixo) e reinicie a API.
-- A API passa a falhar se tentar DDL em runtime — o código já tolera isso
-- (assume as tabelas criadas por migration) e segue funcionando.

-- 1) Cria o usuário da aplicação (troque <senha_app> por uma senha forte e única).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'citacs_app') THEN
    CREATE ROLE citacs_app LOGIN PASSWORD '<senha_app>';
  ELSE
    ALTER ROLE citacs_app WITH PASSWORD '<senha_app>';
  END IF;
END
$$;

-- 1b) Tabelas que a API criava sob demanda: com o usuário só DML ela não consegue mais criar.
CREATE TABLE IF NOT EXISTS integracao_chaves (
  id serial PRIMARY KEY,
  sistema text NOT NULL,
  descricao text NOT NULL DEFAULT '',
  prefixo text NOT NULL,
  hash text UNIQUE NOT NULL,
  criado_por text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  ultimo_uso timestamptz,
  revogada_em timestamptz
);

-- 2) Dá só DML nas tabelas que a API usa (nada de CREATE/ALTER/DROP).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO citacs_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO citacs_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO citacs_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO citacs_app;

-- 3) Revoga o poder de criar objetos do usuário antigo da API (se for trocar o usuário).
-- REVOKE CREATE ON SCHEMA public FROM citacs;
-- (rode só depois de confirmar que a API funciona com citacs_app.)

-- 4) Conferência: conecte com citacs_app e rode — tem que negar:
--    CREATE TABLE teste_ddl (id int);
--    E isto tem que funcionar:
--    SELECT count(*) FROM usuarios;
