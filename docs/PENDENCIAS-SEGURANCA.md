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

## 7. URGENTE — Avaliar o vazamento do `provision-info` (LGPD, art. 48)

Na `main` (o que está no ar hoje, se a produção segue a `main`), o
`GET /api/ztp/provision-info` é **público** desde 17/11/2026 e devolve login e
**senha PPPoE** e **senha do Wi-Fi** de cliente a quem souber o serial da ONT. O código
é público no GitHub, então a rota é fácil de achar. O PR 20 fecha isso; até o deploy dele,
a exposição continua.

1. Faça o deploy do PR 20 (com a chave do GenieACS, item 1) o quanto antes.
2. Procure nos logs do proxy (Traefik/Coolify) chamadas a `/api/ztp/provision-info`
   que não vieram do IP do GenieACS, desde 17/11. Na tabela `ztp_logs` também aparece cada consulta.
3. Se houver chamadas de fora: siga o `docs/PLANO-RESPOSTA-VAZAMENTO.md`, troque a
   senha PPPoE e a do Wi-Fi dos clientes afetados e avalie a comunicação à ANPD e aos
   titulares (prazo de 3 dias úteis a partir da ciência).
4. Registre o resultado da avaliação (mesmo que não tenha havido acesso indevido).

## 8. Senhas de Wi-Fi previsíveis do ZTP

Até este PR, quando o SGP não informava a senha do Wi-Fi, o ZTP usava os 8 últimos
dígitos do telefone do cliente ou `maxxi` + número do contrato (e PPPoE `123` se o SGP
falhasse). Agora é aleatória e ninguém a conhece (não é guardada nem mostrada): o técnico
define a senha do cliente pelo painel na instalação, como já é a regra da NetGo.
Sem a senha PPPoE do SGP, o ZTP não provisiona e grava `PENDENTE_SGP` com o login
do cliente; confirme na Extension do GenieACS que ela tenta de novo no próximo boot/inform.
Confira os clientes provisionados pelo ZTP desde 17/11 (`ztp_logs` com status
`SUCESSO`) e troque a senha do Wi-Fi de quem ainda estiver com a senha automática.

## 9. Segredos expostos no repositório público — o que rotacionar

Varredura de 10/12/2026 em todo o histórico (65 commits, todas as branches) com
gitleaks e busca manual:

| Segredo | Onde estava | Desde | Ação |
|---|---|---|---|
| Senha do Postgres (`citacs_secure_pass`) | `docker-compose.yml`, `.env.example` | 13/11 | **Rotacionar** (item 2) |
| `JWT_SECRET` padrão (`citacs_secret_key`, `citacs_super_secret_jwt_key_change_in_production`) | `docker-compose.yml`, `.env.example` | 13/11 | O código não usa mais JWT (sessão é token no banco). Se o Coolify ainda tem essa variável, apague; se o mesmo valor é usado em outro sistema, troque lá. |

Não foram achadas chaves de OpenAI, SGP, Telegram, Mercado Pago, Meta ou GitHub no
código nem no histórico. Apagar do histórico do git não adianta: o repositório já é
público e pode ter sido clonado; a correção é rotacionar. Considere deixar o
repositório privado.

## 10. Aplicar a migração 005 (auditoria só de inserção)

Por último (depois das 003/004 dos outros PRs e de a API subir uma vez com o PR de senhas): `psql "$DATABASE_URL_ADMIN" -f docs/migrations/005-auditoria-somente-insercao.sql`.
Detalhes e teste em `docs/MIGRACOES.md`.

## 11. LGPD: o que falta de pessoa/jurídico

- Nome e contato do encarregado (DPO) no `/privacidade` e no plano de vazamento.
- Conferir o contrato/DPA da OpenAI (transferência internacional, art. 33).
- Decidir se o Copilot precisa mesmo do nome do cliente (hoje vai para a OpenAI;
  dá para mandar só o login). Mudança no que vai para a IA passa pelo Codex.
- Redis sem senha: está só na rede interna do Docker; se um dia sair dela, ponha `requirepass`.
