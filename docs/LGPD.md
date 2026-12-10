# LGPD no CITacs (Lei 13.709/2018)

> Texto-base técnico (10/12/2026). A parte jurídica (bases legais, encarregado,
> contratos com fornecedores) precisa da revisão da assessoria jurídica.

## 1. Finalidade do tratamento

O CITacs é o painel interno de gerência de rede (TR-069) da CITmax/NetGo. Trata dados
pessoais só para: provisionar e manter o roteador do cliente, diagnosticar falhas
(fibra, WAN, Wi-Fi), dar suporte pelo atendimento (CITchat/AtendeHub) e registrar
quem mexeu em quê (segurança e responsabilização). Nenhum dado é usado para marketing.

## 2. Inventário: o que fica onde

| Dado | Titular | Onde fica | Prazo |
|---|---|---|---|
| Login, nome, perfil, hash scrypt da senha | equipe | `usuarios`, `senhas_anteriores` | enquanto a conta existir |
| Sessões (só sha256 do token) | equipe | `sessoes` | até expirar (apagadas no expurgo diário) |
| Tentativas de login | equipe | `tentativas_login` | 1 dia |
| Quem fez o quê, IP, corpo da ação (sem senhas) | equipe e clientes citados | `auditoria` | `RETENCAO_DIAS` (padrão 180) |
| Serial/MAC da ONT, nome, contrato, login PPPoE, SSID | cliente | `ztp_logs` | `RETENCAO_DIAS` (padrão 180) |
| Chaves de integração (só sha256) | sistemas | `integracao_chaves` | até revogar |
| Telemetria do roteador | cliente | GenieACS (fora deste banco) | regras do GenieACS |
| Cadastro, contrato, senha PPPoE | cliente | SGP (fora deste banco) | regras do SGP |

Senhas de PPPoE e de Wi-Fi **não** são gravadas no CITacs. Segredos de terceiros
(OpenAI, SGP, GenieACS) ficam só em variáveis de ambiente do Coolify, nunca no banco
nem no repositório.

## 3. Compartilhamento e transferência internacional

- GenieACS, SGP e AtendeHub/CITchat: sistemas do próprio provedor, cada um com chave própria.
- OpenAI (Copilot): recebe nome, login PPPoE, plano, bairro, cidade e dados técnicos
  do roteador quando um técnico pede diagnóstico. IP, MAC, endereço completo, SSID e
  senhas são retirados antes (`paraIa` e `wifiSemIdentificacao` em `copilot-util.ts`). É transferência internacional (art. 33):
  conferir o contrato/DPA do fornecedor.

## 4. Pedidos do titular (art. 18)

Prazo de resposta: até 15 dias (art. 19, II). Registrar cada pedido.

**Cliente (assinante)** — pelo login PPPoE completo, só administrador:

```bash
# Acesso/confirmação: o que o CITacs guarda desse cliente (POST para o login não ir para log de proxy)
POST /api/lgpd/assinante           {"login": "<pppoe>"}
# Exclusão: anonimiza o ztp_logs do login (e os registros sem login do mesmo serial)
# e as linhas de auditoria em que o login aparece num valor de texto
POST /api/lgpd/assinante/excluir   {"login": "<pppoe>"}
```

O login é comparado sem ligar para maiúsculas e como palavra inteira (`joao.silva`
não pega `joao.silva2`). Se nada for encontrado, a resposta diz `encontrado: false`:
confira o login. Um pedido que pegaria mais de 500 linhas da auditoria é recusado
(login genérico demais). Fica de fora o identificador do equipamento (`alvo` da
auditoria), que não é dado do cliente por si só.

Depois, atender o mesmo pedido no SGP e no GenieACS (o CITacs avisa na resposta).
A trilha registra o pedido com um resumo sha256 do login, não o login.

**Equipe (usuário do painel)** — `POST /api/usuarios/<id>/excluir-dados` (admin):
anonimiza a conta, apaga sessões e histórico de senhas e anonimiza a auditoria dela.

## 5. Retenção

O expurgo roda sozinho 1x por dia (5 min após subir a API e depois a cada 24 h):
apaga `auditoria` e `ztp_logs` mais velhos que `RETENCAO_DIAS` (30 a 3650, padrão 180),
sessões vencidas e tentativas de login com mais de 1 dia. Rodar na hora:
`POST /api/lgpd/retencao` (admin). Desligar: `RETENCAO_AUTOMATICA=false`.
Se mudar o prazo ou desligar, atualize o texto da página `/privacidade` (diz 180 dias).

## 6. Segurança do banco

- Instalação por provedor (sem dados de outras empresas no mesmo banco): o isolamento
  entre empresas é por instância, não por linha. Se um dia o CITacs virar SaaS
  multiempresa no mesmo banco, é obrigatório coluna `tenant_id` em todas as tabelas
  e Row Level Security antes de pôr o segundo provedor.
- Menor privilégio: API com usuário `citacs_app` só DML (migração 002); `auditoria`
  e `ztp_logs` só INSERT/SELECT, com expurgo e anonimização só por funções (005).
- Senhas com scrypt + salt; tokens de sessão e chaves de integração só como sha256.

## 7. Vazamento

Ver `docs/PLANO-RESPOSTA-VAZAMENTO.md`.
