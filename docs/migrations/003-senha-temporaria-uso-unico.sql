-- 003 — Senha temporária de uso único e com 1 hora de validade (OWASP Forgot Password)
-- Banco: citacs (PostgreSQL 16). Rodar com o usuário administrador do banco, depois da 001.
-- Idempotente: pode rodar mais de uma vez sem erro.
-- A API também cria a coluna sozinha quando tem permissão de DDL; com o usuário só DML (002), rode esta antes do deploy.

ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS senha_temporaria_usada_em timestamptz;

-- Temporárias ainda pendentes passam a valer no máximo 1 hora a partir de agora.
UPDATE usuarios
SET senha_temporaria_expira_em = LEAST(senha_temporaria_expira_em, now() + interval '1 hour')
WHERE trocar_senha = true AND senha_temporaria_expira_em IS NOT NULL;

-- Sessões abertas com senha temporária morrem junto com ela.
UPDATE sessoes s
SET expira_em = LEAST(s.expira_em, u.senha_temporaria_expira_em)
FROM usuarios u
WHERE u.id = s.usuario_id AND u.trocar_senha = true AND u.senha_temporaria_expira_em IS NOT NULL;

-- Senha de troca de senha gravada em texto puro na auditoria antes da correção C2 (a API também faz isso ao subir).
UPDATE auditoria SET detalhe = detalhe - 'corpo'
WHERE acao = 'senha trocada' AND jsonb_typeof(detalhe) = 'object' AND detalhe ? 'corpo';
