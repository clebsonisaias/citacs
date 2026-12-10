-- 001 — Expiração da senha temporária (M3) e histórico de senhas (B6)
-- Banco: citacs (PostgreSQL 16). Rodar com o usuário administrador do banco.
-- Idempotente: pode rodar mais de uma vez sem erro.

ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS senha_temporaria_expira_em timestamptz;

-- Histórico das últimas senhas (impede reutilizar as 5 anteriores).
CREATE TABLE IF NOT EXISTS senhas_anteriores (
  id serial PRIMARY KEY,
  usuario_id int NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  senha_hash text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_senhas_anteriores_usuario ON senhas_anteriores(usuario_id, criado_em DESC);

-- Contagem de tentativas de login por login e por IP (M2).
CREATE TABLE IF NOT EXISTS tentativas_login (
  chave text PRIMARY KEY,
  falhas int NOT NULL DEFAULT 0,
  primeira_falha timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

-- Senhas temporárias antigas (sem prazo) ganham 24h a partir da aplicação.
-- Ajuste o prazo se quiser expirar tudo de imediato (ex.: now() em vez de now() + interval '24 hours').
UPDATE usuarios
SET senha_temporaria_expira_em = now() + interval '24 hours'
WHERE trocar_senha = true AND senha_temporaria_expira_em IS NULL;
