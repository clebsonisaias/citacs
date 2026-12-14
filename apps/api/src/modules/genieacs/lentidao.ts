/**
 * "A internet está lenta": é o link (fibra/PPPoE) ou o Wi-Fi da casa?
 *
 * Responde com o que o ACS já enxerga, para o atendente oferecer a coisa certa
 * (repetidor/mesh, mudar o aparelho para 5 GHz) em vez de mandar técnico de fibra,
 * ou o contrário: não vender repetidor quando o problema é o link.
 *
 * Função pura, sem Nest, para rodar nos testes com `node --test`.
 */

export type OrigemLentidao = 'link' | 'wifi_cobertura' | 'wifi_banda' | 'aparelhos' | 'sem_evidencia';

export interface VereditoLentidao {
  origem: OrigemLentidao;
  titulo: string;
  explicacao: string;
  /** O que o atendente deve fazer/oferecer. */
  oferecer: string;
  /** Texto pronto para mandar ao cliente. */
  fraseCliente: string;
}

export interface EntradaLentidao {
  /** Achados do diagnóstico (só camada e gravidade importam aqui). */
  achados: Array<{ camada: string; gravidade: string; mensagem: string }>;
  estacoes: Array<{ qualidade: string; banda: '2.4GHz' | '5GHz' | null }>;
  /** O roteador tem rede 5 GHz ligada. */
  tem5g: boolean;
  ativos: number;
}

export function vereditoLentidao(e: EntradaLentidao): VereditoLentidao {
  const link = e.achados.find((a) => (a.camada === 'fibra' || a.camada === 'wan') && (a.gravidade === 'alta' || a.gravidade === 'media'));
  if (link) {
    return {
      origem: 'link',
      titulo: 'A lentidão vem do link, não do Wi-Fi',
      explicacao: link.mensagem,
      oferecer: 'Resolver o link primeiro (ver o achado acima). Não oferecer repetidor nem trocar canal: todos os aparelhos sentem o problema, inclusive no cabo.',
      fraseCliente: 'Identificamos uma instabilidade na sua conexão e já estamos tratando. Não é o seu Wi-Fi nem os seus aparelhos.',
    };
  }

  const comSinal = e.estacoes.filter((s) => s.qualidade !== 'desconhecido');
  const fracos = comSinal.filter((s) => s.qualidade === 'fraco' || s.qualidade === 'ruim');
  if (comSinal.length && fracos.length / comSinal.length >= 0.5) {
    return {
      origem: 'wifi_cobertura',
      titulo: 'É o alcance do Wi-Fi',
      explicacao: `${fracos.length} de ${comSinal.length} aparelhos no Wi-Fi estão com sinal fraco. O link está bom: a perda é a distância e as paredes até o roteador.`,
      oferecer: 'Pedir para colocar o roteador num ponto central e alto, longe de micro-ondas e espelhos. Se a casa é grande ou tem laje/parede grossa, oferecer repetidor ou mesh.',
      fraseCliente: 'A sua internet está chegando bem até o roteador. A lentidão acontece porque alguns aparelhos estão longe dele. Dá para melhorar mudando o roteador de lugar ou com um repetidor/mesh.',
    };
  }

  const boas24 = comSinal.filter((s) => s.banda === '2.4GHz' && (s.qualidade === 'otimo' || s.qualidade === 'bom'));
  if (e.tem5g && boas24.length >= 3 && boas24.length / comSinal.length >= 0.6) {
    return {
      origem: 'wifi_banda',
      titulo: 'Aparelhos presos no 2.4 GHz',
      explicacao: `${boas24.length} de ${comSinal.length} aparelhos estão no 2.4 GHz com sinal bom, mesmo havendo rede 5 GHz. O 2.4 GHz é mais lento e disputado com os vizinhos.`,
      oferecer: 'Orientar o cliente a conectar celular, TV e notebook na rede 5 GHz (os que estiverem perto do roteador). Deixar no 2.4 só o que fica longe ou não tem 5 GHz.',
      fraseCliente: 'A sua internet está boa. Para ficar mais rápida no celular e na TV, conecte esses aparelhos na rede 5G do roteador, que é mais rápida.',
    };
  }

  if (e.ativos >= 15) {
    return {
      origem: 'aparelhos',
      titulo: 'Muitos aparelhos usando ao mesmo tempo',
      explicacao: `${e.ativos} aparelhos ativos dividindo o plano. O link e o Wi-Fi estão bons.`,
      oferecer: 'Verificar se o plano comporta o uso da casa (câmeras, TVs, downloads) e, se fizer sentido, oferecer um plano maior.',
      fraseCliente: 'A sua conexão está funcionando bem, mas há muitos aparelhos usando a internet ao mesmo tempo, e eles dividem a velocidade.',
    };
  }

  return {
    origem: 'sem_evidencia',
    titulo: 'Nada aponta para o link nem para o Wi-Fi',
    explicacao: comSinal.length
      ? 'O link e o sinal dos aparelhos no Wi-Fi estão bons nos dados do ACS.'
      : 'O link está bom, mas o roteador não informa o sinal dos aparelhos no Wi-Fi.',
    oferecer: 'Rodar o teste de velocidade pelo ACS (mede o link sem o Wi-Fi) e pedir ao cliente um teste com o celular perto do roteador. Se os dois derem o plano, o problema é o aparelho ou o site.',
    fraseCliente: 'Vamos fazer um teste rápido: com o celular perto do roteador, abra um teste de velocidade e nos mande o resultado.',
  };
}
