# Pendências de segurança — o que só o Clebson pode fazer

Correções de código aplicadas em 10/12/2026 no clone local (ver relatório da
auditoria). Os itens abaixo exigem ação em produção, no banco ou no GenieACS —
não dá para fazer só com código.

## 1. URGENTE — Chave do GenieACS para o ZTP (C1)

O `GET /api/ztp/provision-info` agora exige `Authorization: Bearer <chave>`
(sistema `genieacs`). Sem a chave configurada na Extension do GenieACS, o
provisionamento Zero-Touch para de funcionar no próximo deploy.

Passos:

1. Crie a chave no painel do CITacs (Integrações) com sistema `genieacs`
   (ou adicione `genieacs:<sha256 da chave>` ao `INTEGRACAO_CHAVES` no Coolify).
2. Na Extension do GenieACS, passe a chamar o endpoint com o cabeçalho:
   `Authorization: Bearer <chave gerada>`.
3. Teste: sem a chave, o endpoint tem que dar 401; com ela, 200.
4. Confirme que a senha PPPoE/Wi-Fi só é devolvida com o serial exato (ou MAC conferido).

Enquanto a chave não estiver configurada, o endpoint continua fechado para
todo mundo — inclusive para o GenieACS.

## 2. URGENTE — Rotacionar a senha do Postgres (A1)

A senha antiga estava escrita no `docker-compose.yml` e no `.env.example`
de um repositório público. Ela já foi removida do código (agora só placeholder),
mas continua válida no banco até ser trocada.

Passos:

```sql
-- Conecte no Postgres como administrador e troque a senha:
ALTER ROLE citacs WITH PASSWORD '<nova senha forte e única>';
```

1. Atualize o segredo `POSTGRES_PASSWORD` e o `DATABASE_URL` no Coolify.
2. Reinicie a API e confirme que o login funciona.
3. Verifique se a senha antiga era reutilizada em outro lugar (outro serviço,
   outro banco, planilha) e troque lá também.
4. Se a senha antiga estava em backup de repositório ou histórico de git
   público, considere que ela já é conhecida.

## 3. Limpar as senhas em texto puro do log de auditoria (C2)

Toda troca de senha registrada antes da correção gravou a senha atual e a nova
em texto puro na tabela `auditoria` (ação `'senha trocada'`). Apague-as:

```sql
UPDATE auditoria SET detalhe = '{"corpo":"[removido]"}' WHERE acao = 'senha trocada';
```

Confira depois:

```sql
SELECT count(*) FROM auditoria WHERE acao = 'senha trocada' AND detalhe::text NOT LIKE '%[removido]%';
-- tem que voltar 0
```

Depois da limpeza, peça a quem trocou a senha recentemente que troque de novo,
por precaução.

## 4. Aplicar as migrations (M3, M5, B6, M2)

```bash
psql "$DATABASE_URL_ADMIN" -f docs/migrations/001-senha-temporaria-expiracao.sql
psql "$DATABASE_URL_ADMIN" -f docs/migrations/002-usuario-app-dml.sql
```

Detalhes em `docs/MIGRACOES.md`. Depois da 002, troque o `DATABASE_URL` da API
para o usuário `citacs_app` e reinicie.

## 5. Revisar os textos de LGPD

- `apps/web/src/app/privacidade/page.tsx` — aviso de privacidade (falta o
  contato do encarregado/DPO).
- `docs/PLANO-RESPOSTA-VAZAMENTO.md` — plano de resposta a vazamento (faltam
  os responsáveis e prazos internos).
- Ambos precisam da revisão da assessoria jurídica antes de serem considerados finais.

## 6. Configurar a credencial do NBI do GenieACS (B9, opcional)

Se o GenieACS aceitar usuário/senha no NBI, defina `GENIEACS_NBI_USER` e
`GENIEACS_NBI_PASS` no Coolify. Sem eles, a API segue sem autenticação no NBI
(rede interna isolada).
