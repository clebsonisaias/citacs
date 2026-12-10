-- 004: sessão com expiração por inatividade, rotação do token e família de tokens.
-- Idempotente e independente das outras migrações (só mexe na tabela sessoes, que
-- existe desde o login). Rodar com o usuário administrador do banco: a API, com
-- usuário só DML, não consegue criar colunas. Precisa do Postgres 13+ (gen_random_uuid).
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS ultimo_uso timestamptz NOT NULL DEFAULT now();
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS girada_em timestamptz;
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS familia text NOT NULL DEFAULT gen_random_uuid()::text;
CREATE INDEX IF NOT EXISTS idx_sessoes_usuario ON sessoes(usuario_id);
CREATE INDEX IF NOT EXISTS idx_sessoes_familia ON sessoes(familia);
