# Plano de resposta a vazamento de dados — CITacs

> TEXTO-BASE (10/12/2026). Precisa da revisão da assessoria jurídica e do
> preenchimento dos responsáveis e prazos internos antes de ser considerado final.
> Base legal: LGPD (Lei 13.709/2018), arts. 48 e 49.

## 1. O que é um incidente

Qualquer evento que exponha, altere, apague ou permita acesso indevido a dados
pessoais tratados pelo CITacs — por exemplo: senha de cliente ou de PPPoE/Wi-Fi
vazada em log, acesso ao banco por credencial comprometida, endpoint público
devolvendo dado de cliente, ou acesso indevido ao painel.

## 2. Quem faz o quê

| Papel | Responsável | Contato |
|---|---|---|
| Quem detecta e avisa | Qualquer membro da equipe | [canal interno a preencher] |
| Coordenação do incidente | [nome a preencher] | [contato a preencher] |
| Encarregado (DPO) | [nome a preencher] | [contato a preencher] |
| Técnico (banco, API, rede) | [nome a preencher] | [contato a preencher] |

## 3. Passos (em ordem)

1. **Conter (imediato):** revogar a credencial/chave comprometida; derrubar as
   sessões afetadas; fechar o endpoint ou acesso indevido; tirar o serviço do ar
   se não houver outro jeito de conter.
2. **Preservar evidência:** não apagar logs. Copiar os registros de `auditoria`,
   `ztp_logs` e os logs da API do período do incidente para um local separado.
3. **Avaliar (em até 24h):** quais dados foram atingidos, quantos titulares,
   se havia senha em texto puro, se o dado saiu para fora da rede interna.
4. **Eliminar a causa:** corrigir a falha (ex.: fechar endpoint, corrigir filtro
   de log, rotacionar segredo) e confirmar que o acesso indevido parou.
5. **Comunicar à ANPD:** em até 3 dias úteis da ciência do incidente, se houver
   risco relevante aos titulares (art. 48, § 1º, LGPD), com: natureza dos dados,
   titulares afetados, medidas tomadas e contato do encarregado.
6. **Comunicar os titulares afetados:** no mesmo prazo, em linguagem simples:
   o que aconteceu, quais dados, o que fazer (ex.: trocar senha) e o canal de contato.
7. **Registrar:** abrir um registro do incidente (data, causa, dados, titulares,
   medidas, comunicações) e guardar por pelo menos 5 anos.
8. **Revisar:** em até 30 dias, revisar o que falhou e ajustar o plano.

## 4. Contatos úteis

- ANPD — comunicação de incidente: https://www.gov.br/anpd
- Encarregado (DPO): [contato a preencher]
- Administrador do CITacs: [contato a preencher]

## 5. Revisão

Revisar este plano a cada 12 meses ou após qualquer incidente.
