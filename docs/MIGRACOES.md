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
# Só depois que a API nova subir uma vez:
psql "$DATABASE_URL_ADMIN" -f docs/migrations/005-auditoria-somente-insercao.sql
```

Ordem: **001, 002, 003, 004, depois 005**. A 003 e a 004 precisam estar aplicadas ANTES de subir a versão da API que as usa,
se a API já roda com o usuário só DML. A 005 vem por último e só depois que a API nova subir uma vez (ela limpa senhas
antigas da auditoria na subida, o que a 005 passa a impedir). Todas são idempotentes (dá para rodar de novo).

## Arquivos

| Arquivo | O quê |
|---|---|
| `001-senha-temporaria-expiracao.sql` | Coluna `senha_temporaria_expira_em` (M3), tabelas `senhas_anteriores` (B6) e `tentativas_login` (M2) |
| `002-usuario-app-dml.sql` | Usuário `citacs_app` só com SELECT/INSERT/UPDATE/DELETE (M5) |
| `003-senha-temporaria-uso-unico.sql` | Senha temporária de uso único e 1 h de validade; limpa senha em texto puro da auditoria |
| `004-sessao-inatividade-rotacao.sql` | Colunas `ultimo_uso`, `girada_em` e `familia` em `sessoes` (inatividade, rotação e família do token) |
| `005-auditoria-somente-insercao.sql` | `auditoria` e `ztp_logs` viram só INSERT/SELECT para a API; expurgo (mínimo 30 dias) e anonimização LGPD só pelas funções `citacs_*` |

## Depois de aplicar a 002

1. Troque o `DATABASE_URL` da API no Coolify para o usuário `citacs_app`
   (com a senha definida na 002).
2. Reinicie a API e confirme no log que subiu sem erro.
3. Teste o login, a troca de senha e uma alteração de Wi-Fi.
4. Só então revogue o `CREATE` do usuário antigo (passo 3 da 002).

## Depois de aplicar a 005

1. Conectado como `citacs_app`, `DELETE FROM auditoria WHERE false;` tem que dar
   *permission denied*, e `SELECT has_function_privilege('citacs_expurgar_auditoria(int)', 'EXECUTE');`
   tem que dar `t`. **Não** rode as funções `citacs_expurgar_*` para testar: elas apagam de verdade
   tudo o que for mais velho que o prazo (mínimo 30 dias).
2. A API funciona com ou sem a 005: sem ela, usa o SQL direto (comportamento antigo).
