# Migrations — CITacs

As tabelas do CITacs eram criadas pela própria API na primeira chamada
(`CREATE TABLE IF NOT EXISTS` em cada módulo). Isso exige que o usuário do
banco tenha poder de DDL em produção (M5). A partir de agora, a criação e
alteração de tabelas vive aqui, em SQL versionado, e a API tolera rodar com
um usuário só DML (ela registra um aviso no log e segue).

## Como aplicar

```bash
# Com o usuário administrador do banco (nunca com o usuário da API):
psql "$DATABASE_URL_ADMIN" -f docs/migrations/001-senha-temporaria-expiracao.sql
psql "$DATABASE_URL_ADMIN" -f docs/migrations/002-usuario-app-dml.sql
psql "$DATABASE_URL_ADMIN" -f docs/migrations/003-senha-temporaria-uso-unico.sql
psql "$DATABASE_URL_ADMIN" -f docs/migrations/004-sessao-inatividade-rotacao.sql
```

Ordem: **001, 002, 003, 004**. Todas são idempotentes (dá para rodar de novo). A 003 e a 004 precisam
estar aplicadas ANTES de subir a versão da API que as usa, se a API já roda com o usuário só DML.

## Arquivos

| Arquivo | O quê |
|---|---|
| `001-senha-temporaria-expiracao.sql` | Coluna `senha_temporaria_expira_em` (M3), tabelas `senhas_anteriores` (B6) e `tentativas_login` (M2) |
| `002-usuario-app-dml.sql` | Usuário `citacs_app` só com SELECT/INSERT/UPDATE/DELETE (M5) |
| `003-senha-temporaria-uso-unico.sql` | Senha temporária de uso único e 1 h de validade; limpa senha em texto puro da auditoria |
| `004-sessao-inatividade-rotacao.sql` | Colunas `ultimo_uso`, `girada_em` e `familia` em `sessoes` (inatividade, rotação e família do token) |

## Depois de aplicar a 002

1. Troque o `DATABASE_URL` da API no Coolify para o usuário `citacs_app`
   (com a senha definida na 002).
2. Reinicie a API e confirme no log que subiu sem erro.
3. Teste o login, a troca de senha e uma alteração de Wi-Fi.
4. Só então revogue o `CREATE` do usuário antigo (passo 3 da 002).
