-- 003 — Senha temporária de uso único e com 1 hora de validade (OWASP Forgot Password)
-- Banco: citacs (PostgreSQL 16). Rodar com o usuário administrador do banco, depois da 001.
-- Idempotente: pode rodar mais de uma vez sem erro.
-- A API também cria a coluna sozinha quando tem permissão de DDL; com o usuário só DML (002), rode esta ANTES do deploy:
-- sem a coluna, a API nova se recusa a subir (e o deploy sem queda mantém a versão anterior).

ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS senha_temporaria_usada_em timestamptz;

-- Temporárias ainda pendentes passam a valer no máximo 1 hora a partir de agora.
-- (Inclui as sem prazo, de antes da 001.) A API também faz isso ao subir.
UPDATE usuarios
SET senha_temporaria_expira_em = LEAST(COALESCE(senha_temporaria_expira_em, 'infinity'), now() + interval '1 hour')
WHERE trocar_senha = true AND (senha_temporaria_expira_em IS NULL OR senha_temporaria_expira_em > now() + interval '1 hour');

-- Sessões abertas com senha temporária (só servem para trocar a senha): no máximo 30 minutos daqui.
UPDATE sessoes s
SET expira_em = now() + interval '30 minutes'
FROM usuarios u
WHERE u.id = s.usuario_id AND u.trocar_senha = true AND s.expira_em > now() + interval '30 minutes';

-- Senha de troca de senha gravada em texto puro na auditoria antes da correção C2 (a API também faz isso ao subir).
DO $$
BEGIN
  IF to_regclass('public.auditoria') IS NOT NULL THEN
    UPDATE auditoria SET detalhe = detalhe - 'corpo'
    WHERE acao = 'senha trocada' AND jsonb_typeof(detalhe) = 'object' AND detalhe ? 'corpo';
  END IF;
END $$;
