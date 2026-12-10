-- 003: sessão com expiração por inatividade e rotação do token.
-- Idempotente. Rodar com o usuário administrador do banco (a API, com usuário
-- só DML, não consegue criar colunas).
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS ultimo_uso timestamptz NOT NULL DEFAULT now();
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS girada_em timestamptz;
CREATE INDEX IF NOT EXISTS idx_sessoes_usuario ON sessoes(usuario_id);
