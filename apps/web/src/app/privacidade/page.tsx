import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacidade · CITacs" };

/**
 * Aviso de privacidade (LGPD, Lei 13.709/2018).
 * TEXTO-BASE: precisa da revisão da assessoria jurídica antes de publicar
 * e do preenchimento do contato do encarregado (seção 6).
 */
export default function PrivacidadePage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-10 text-sm leading-relaxed">
      <p className="mb-2 text-xs uppercase tracking-widest opacity-70">CITacs · Aviso de privacidade</p>
      <h1 className="mb-6 text-2xl font-bold">Como tratamos os seus dados</h1>

      <p className="mb-4 rounded border border-amber-500/40 bg-amber-500/10 p-3">
        Texto-base elaborado em 10/12/2026. Precisa da revisão da assessoria jurídica e do
        preenchimento do contato do encarregado (seção 6) antes de ser considerado final.
      </p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">1. Finalidade</h2>
      <p className="mb-4">
        O CITacs é o painel interno de gerência de rede da CITmax/NetGo. Tratamos dados
        pessoais somente para operar, monitorar e dar suporte à rede de internet dos
        clientes: identificar o roteador e o contrato, diagnosticar falhas de fibra, WAN
        e Wi-Fi, registrar quem alterou o quê no painel e atender o cliente.
      </p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">2. Quais dados tratamos</h2>
      <ul className="mb-4 list-disc pl-6">
        <li>Da equipe: login, nome, perfil de acesso e registros de login e de alterações.</li>
        <li>Dos clientes (vindos do SGP): nome, login PPPoE, contrato, telefone e dados de telemetria do roteador (sinal óptico, IP, SSID).</li>
        <li>De acesso: endereço IP e data/hora das ações registradas em auditoria.</li>
      </ul>
      <p className="mb-4">
        Senhas de acesso ao painel são guardadas somente como hash (nunca em texto puro).
        Senhas de PPPoE e de Wi-Fi dos clientes não ficam guardadas no CITacs: são
        consultadas no SGP só no momento do provisionamento.
      </p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">3. Base legal</h2>
      <p className="mb-4">
        O tratamento se apoia na execução do contrato de prestação do serviço de internet
        (art. 7º, V, da LGPD) e no legítimo interesse do provedor em manter a rede segura
        e funcionando (art. 7º, IX), com os registros de auditoria guardados para
        segurança e responsabilização.
      </p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">4. Com quem compartilhamos</h2>
      <p className="mb-4">
        Os dados não são vendidos nem compartilhados com terceiros para marketing. O acesso
        é restrito à equipe autorizada do provedor e aos sistemas que operam a rede
        (GenieACS, SGP e AtendeHub), cada um com acesso só ao necessário.
      </p>
      <p className="mb-4">
        O assistente de diagnóstico (Copilot) pode usar um serviço de inteligência artificial
        de terceiro (OpenAI, com servidores fora do Brasil). Antes do envio, o CITacs retira
        IP, MAC, endereço completo, SSID e qualquer senha. Vão o nome e o login PPPoE do
        cliente, o plano, o bairro e a cidade, e os dados técnicos do roteador (sinal,
        quedas, uso de canal), só quando um técnico pede o diagnóstico. Essa
        transferência internacional se apoia nas garantias contratuais do fornecedor
        (art. 33 da LGPD).
      </p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">5. Retenção e exclusão</h2>
      <p className="mb-4">
        Registros de auditoria e de provisionamento são mantidos por até 180 dias e depois
        apagados automaticamente, uma vez por dia. O titular pode pedir a confirmação, o acesso, a correção
        e a exclusão dos seus dados (art. 18 da LGPD) pelo canal da seção 6. A exclusão
        anonimiza os registros do titular no CITacs (pelo login PPPoE, para clientes, ou
        pela conta, para a equipe), e o pedido é repassado ao SGP e ao GenieACS quando
        os abranger; dados que a lei obriga a guardar por
        mais tempo ficam retidos só pelo prazo legal.
      </p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">6. Encarregado e contato</h2>
      <p className="mb-4">
        Encarregado pelo tratamento de dados (DPO): [nome e e-mail a preencher]. Pedidos
        de titulares (acesso, correção, exclusão) também podem ser feitos ao administrador
        do CITacs.
      </p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">7. Vazamento de dados</h2>
      <p className="mb-4">
        Em caso de incidente de segurança, seguimos o plano de resposta a vazamento
        documentado no CITacs: contenção, avaliação do risco, comunicação à ANPD e aos
        titulares afetados nos prazos da LGPD.
      </p>

      <p className="mt-8 opacity-70">Última atualização: 10/12/2026.</p>
    </main>
  );
}
