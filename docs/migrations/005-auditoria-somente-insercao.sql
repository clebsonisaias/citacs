-- 005 — Trilha de auditoria só de inserção para a API (menor privilégio) e LGPD
-- Banco: citacs (PostgreSQL 16). Rodar com o usuário ADMINISTRADOR do banco (superusuário ou dono
-- atual das tabelas; senão o ALTER OWNER falha e a transação inteira volta, sem aplicar nada),
-- DEPOIS da 002 (usuário citacs_app) e das 003/004 dos outros PRs. Idempotente.
--
-- Por quê: com a 002, o usuário da API (citacs_app) ainda podia UPDATE/DELETE na
-- auditoria e no ztp_logs. Quem roubasse a senha do banco da API apagava o rastro.
-- Agora a API só INSERE e LÊ; apagar e anonimizar passam por funções que fazem
-- só isso, com mínimo de 30 dias de retenção (não dá para apagar o rastro recente).

BEGIN;

-- Garante que a ztp_logs existe (antes ela nascia na 1ª chamada do ZTP).
CREATE TABLE IF NOT EXISTS ztp_logs (
  id serial PRIMARY KEY,
  serial text NOT NULL,
  mac text,
  fabricante text,
  modelo text,
  cliente_nome text,
  contrato_id text,
  pppoe_login text,
  vlan int,
  wifi_ssid text,
  status text NOT NULL,
  detalhes text,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ztp_logs_serial ON ztp_logs(serial);
CREATE INDEX IF NOT EXISTS idx_ztp_logs_criado_em ON ztp_logs(criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_ztp_logs_pppoe ON ztp_logs(pppoe_login);
CREATE TABLE IF NOT EXISTS auditoria (
  id bigserial PRIMARY KEY,
  quando timestamptz NOT NULL DEFAULT now(),
  usuario_id int,
  login text NOT NULL,
  ip text,
  acao text NOT NULL,
  alvo text,
  resultado text NOT NULL,
  detalhe jsonb,
  conta_no_freio boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS auditoria_quando ON auditoria (quando DESC);
-- Tabelas criadas pela própria API em runtime têm a API como dona, e o REVOKE não vale
-- para o dono. Passa as duas ao administrador ANTES dos GRANT/REVOKE abaixo.
ALTER TABLE public.ztp_logs OWNER TO CURRENT_USER;
ALTER TABLE public.auditoria OWNER TO CURRENT_USER;

-- 1) Expurgo de retenção (mínimo 30 dias).
CREATE OR REPLACE FUNCTION citacs_expurgar_auditoria(dias int) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM public.auditoria WHERE quando < now() - make_interval(days => GREATEST(dias, 30));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION citacs_expurgar_ztp(dias int) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM public.ztp_logs WHERE criado_em < now() - make_interval(days => GREATEST(dias, 30));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- 2) Exclusão a pedido do titular (LGPD, art. 18, VI).
-- Usuário do painel: tira login, IP e detalhe das linhas dele.
CREATE OR REPLACE FUNCTION citacs_anonimizar_usuario_auditoria(usuario_alvo int) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  UPDATE public.auditoria SET login = 'titular excluído', ip = NULL, detalhe = NULL WHERE usuario_id = usuario_alvo;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Cliente (login PPPoE inteiro, 3 a 64 caracteres). Procura o login só nos VALORES
-- de texto do detalhe (nunca nas chaves), como palavra inteira e sem ligar para
-- maiúsculas. Recusa pedidos que pegariam mais de 500 linhas (login genérico demais
-- viraria um jeito de apagar a trilha) e grava a própria execução na auditoria.
CREATE OR REPLACE FUNCTION citacs_login_no_texto(texto text, login_pppoe text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT lower(texto) ~ ('(^|[^a-z0-9._@-])'
    || regexp_replace(lower(login_pppoe), '([.*+?^${}()|\[\]\\])', '\\\1', 'g')
    || '($|[^a-z0-9._@-])')
$$;

CREATE OR REPLACE FUNCTION citacs_anonimizar_assinante_auditoria(login_pppoe text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  ids bigint[];
  n bigint;
BEGIN
  IF login_pppoe IS NULL OR length(trim(login_pppoe)) < 3 OR length(trim(login_pppoe)) > 64 THEN
    RAISE EXCEPTION 'login inválido';
  END IF;
  -- Sem tabela temporária: um objeto em pg_temp criado por quem chama rodaria como o dono.
  SELECT array_agg(a.id) INTO ids FROM public.auditoria a
   WHERE a.detalhe IS NOT NULL
     AND EXISTS (SELECT 1 FROM jsonb_path_query(a.detalhe, 'strict $.**') v
                  WHERE jsonb_typeof(v) = 'string' AND public.citacs_login_no_texto(v #>> '{}', trim(login_pppoe)));
  n := coalesce(cardinality(ids), 0);
  IF n > 500 THEN
    RAISE EXCEPTION 'o pedido pegaria % registros da auditoria; confira o login', n;
  END IF;
  UPDATE public.auditoria SET detalhe = '{"anonimizado":"LGPD"}'::jsonb WHERE id = ANY(ids);
  INSERT INTO public.auditoria (login, acao, resultado, detalhe)
  VALUES ('banco', 'lgpd anonimização da auditoria', 'ok',
          jsonb_build_object('linhas', n, 'titular', 'sha256:' || left(encode(sha256(convert_to(lower(trim(login_pppoe)), 'UTF8')), 'hex'), 16)));
  RETURN n;
END $$;

-- ztp_logs: as linhas do login e as sem login (PENDENTE/NEGADO) do(s) mesmo(s) serial(is).
-- Linhas de outro cliente no mesmo serial (ONT reaproveitada) ficam intactas.
CREATE OR REPLACE FUNCTION citacs_anonimizar_assinante_ztp(login_pppoe text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  IF login_pppoe IS NULL OR length(trim(login_pppoe)) < 3 OR length(trim(login_pppoe)) > 64 THEN
    RAISE EXCEPTION 'login inválido';
  END IF;
  UPDATE public.ztp_logs SET serial = 'anonimizado', cliente_nome = 'titular excluído', contrato_id = NULL,
         pppoe_login = NULL, wifi_ssid = NULL, mac = NULL, detalhes = NULL
   WHERE lower(pppoe_login) = lower(trim(login_pppoe))
      OR (pppoe_login IS NULL
          AND serial IN (SELECT z.serial FROM public.ztp_logs z WHERE lower(z.pppoe_login) = lower(trim(login_pppoe))));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- 2b) Freio da integração: a reserva nasce 'pendente' e é fechada com o resultado.
-- Só mexe em linha 'pendente', só para 'ok' ou 'erro', e só nas últimas 2 horas:
-- não serve para reescrever o rastro.
CREATE OR REPLACE FUNCTION citacs_concluir_reserva(reserva bigint, novo_resultado text, novo_detalhe jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  IF novo_resultado NOT IN ('ok', 'erro') THEN
    RAISE EXCEPTION 'resultado inválido';
  END IF;
  UPDATE public.auditoria SET resultado = novo_resultado, detalhe = novo_detalhe
   WHERE id = reserva AND resultado = 'pendente' AND quando > now() - interval '2 hours';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- 3) Só a API chama as funções; ninguém mais.
REVOKE ALL ON FUNCTION citacs_login_no_texto(text, text), citacs_expurgar_auditoria(int), citacs_expurgar_ztp(int),
  citacs_anonimizar_usuario_auditoria(int), citacs_anonimizar_assinante_auditoria(text),
  citacs_anonimizar_assinante_ztp(text), citacs_concluir_reserva(bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION citacs_expurgar_auditoria(int), citacs_expurgar_ztp(int),
  citacs_anonimizar_usuario_auditoria(int), citacs_anonimizar_assinante_auditoria(text),
  citacs_anonimizar_assinante_ztp(text), citacs_concluir_reserva(bigint, text, jsonb) TO citacs_app;

-- 4) A API passa a só inserir e ler a auditoria e o ztp_logs.
GRANT SELECT, INSERT ON auditoria, ztp_logs TO citacs_app;
REVOKE UPDATE, DELETE, TRUNCATE ON auditoria, ztp_logs FROM citacs_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO citacs_app;
COMMIT;

-- 5) Conferência (conectado como citacs_app) — tem que NEGAR:
--    DELETE FROM public.auditoria WHERE false;                -- permission denied
--    UPDATE ztp_logs SET status = status WHERE false;  -- permission denied
--    E a permissão nas funções (NÃO rode citacs_expurgar_* para testar: elas apagam de verdade):
--    SELECT has_function_privilege('citacs_expurgar_auditoria(int)', 'EXECUTE');  -- t
