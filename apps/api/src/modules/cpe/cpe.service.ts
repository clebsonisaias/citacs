import { Injectable, NotFoundException } from '@nestjs/common';
import { GenieacsService } from '../genieacs/genieacs.service';
import { CausaQuedaInfo, SgpService } from '../sgp/sgp.service';
import { HistoricoQuedasService } from '../sgp/historico-quedas.service';
import { contagemVazia, decidirTipoIncidente, ENERGIA_LIMITE_MS, mapComLimite, ponInteira, refinarPorAlcance } from '../sgp/causa-queda';
import { analisarSentidoOptico, leituraDoSgp, ponsComDefeitoDeModulo } from '../sgp/sentido-optico';
import { diagnosticar } from '../genieacs/diagnostico';
import { encontrarSumidosDoAcs, vereditoSumido } from '../sgp/sumido-acs';
import { 
  AlertaRadarPreditivo, 
  CpeDevice, 
  RespostaRadarPreditivo, 
  TipoAlertaRadar, 
  IncidenteFibra, 
  CpeFantasmaAlerta,
  CausaQuedaOnu,
} from '@citacs/shared';

@Injectable()
export class CpeService {
  constructor(
    private readonly genieacsService: GenieacsService,
    private readonly sgpService: SgpService,
    private readonly historicoQuedas: HistoricoQuedasService,
  ) {}

  async listCpes(search?: string): Promise<CpeDevice[]> {
    const devices = await this.genieacsService.getDevices();

    // Enriquece com o nome do assinante via SGP em paralelo
    if (this.sgpService.configurado && devices.length > 0) {
      await Promise.allSettled(
        devices.map(async (d) => {
          try {
            const vinculo = await this.sgpService.clienteDoRoteador(d);
            if (vinculo.cliente?.nome) {
              d.subscriberName = vinculo.cliente.nome;
            }
          } catch {
            // Silencioso para não quebrar a listagem de CPEs
          }
        }),
      );
    }

    if (!search) return devices;

    const term = search.toLowerCase();
    return devices.filter(
      (c) =>
        c.serialNumber.toLowerCase().includes(term) ||
        c.modelName.toLowerCase().includes(term) ||
        (c.subscriberName && c.subscriberName.toLowerCase().includes(term)) ||
        (c.macAddress && c.macAddress.toLowerCase().includes(term)) ||
        (c.ipAddress && c.ipAddress.includes(term)) ||
        (c.pppoeUsername && c.pppoeUsername.toLowerCase().includes(term))
    );
  }

  async getCpeById(id: string): Promise<CpeDevice | null> {
    const cpe = await this.genieacsService.getDeviceById(id);
    if (cpe && this.sgpService.configurado) {
      try {
        const vinculo = await this.sgpService.clienteDoRoteador(cpe);
        if (vinculo.cliente?.nome) {
          cpe.subscriberName = vinculo.cliente.nome;
        }
      } catch {
        // Silencioso
      }
    }
    return cpe;
  }

  /** "Está lento": link ou Wi-Fi, com o que oferecer e a frase para o cliente. */
  async vereditoLentidao(id: string) {
    const achado = await this.genieacsService.getDeviceComParams(id);
    if (!achado) throw new NotFoundException('Dispositivo não encontrado no ACS');
    const { cpe, params } = achado;
    if (!cpe.online) return { online: false, lentidao: null };
    const [planoMbps, onu] = await Promise.all([
      this.sgpService.planoMbpsDoCpe(cpe),
      this.sgpService.leituraOnuDoCliente(cpe.pppoeUsername),
    ]);
    // Com a ONU bridge lida da OLT, fibra ruim também conta como "é o link".
    const d = diagnosticar(params, { online: true, ultimoInform: cpe.lastInform, planoMbps, optica: onu?.analiseOptica ?? undefined });
    return { online: true, lentidao: d.lentidao };
  }

  async getParameters(id: string): Promise<Array<[string, string, boolean]>> {
    return this.genieacsService.getDeviceParametersFlat(id);
  }

  async reboot(id: string): Promise<any> {
    return this.genieacsService.reboot(id);
  }

  async factoryReset(id: string): Promise<any> {
    return this.genieacsService.factoryReset(id);
  }

  async deleteCpe(id: string): Promise<any> {
    return this.genieacsService.deleteDevice(id);
  }

  async configureWifi(
    id: string,
    radioBand: '2.4GHz' | '5GHz',
    config: { ssid?: string; password?: string; channel?: number | 'auto' }
  ): Promise<any> {
    if (config.ssid) {
      // Padrão institucional exclusivo NetGo: NetGo_xxxx
      const sufixo = config.ssid.replace(/^NetGo_/i, '').trim();
      config.ssid = `NetGo_${sufixo}`;
    }
    return this.genieacsService.setWifiConfig(id, radioBand, config);
  }

  async refresh(id: string): Promise<any> {
    return this.genieacsService.refreshParameters(id, ['InternetGatewayDevice']);
  }

  async getPingDiagnostics(id: string) {
    return this.genieacsService.getPingDiagnostics(id);
  }

  async triggerPingDiagnostics(id: string, host = '8.8.8.8', count = 4) {
    return this.genieacsService.triggerPingDiagnostics(id, host, count);
  }

  async triggerSpeedtest(id: string, downloadUrl?: string) {
    return this.genieacsService.triggerSpeedtest(id, downloadUrl);
  }

  async otimizarCanalWifi(id: string, band: '2.4GHz' | '5GHz') {
    const cpe = await this.genieacsService.getDeviceById(id);
    if (!cpe) throw new Error('CPE não encontrado');

    const radio = cpe.wifi?.find((w) => w.band === band);
    const canalAtual = radio?.channel;

    let canalRecomendado: number = 6;
    let motivo = '';

    if (band === '2.4GHz') {
      if (canalAtual === 6) canalRecomendado = 1;
      else if (canalAtual === 1) canalRecomendado = 11;
      else canalRecomendado = 6;
      motivo = `Canal ${canalRecomendado} selecionado por possuir espectro limpo de 20 MHz sem sobreposição lateral.`;
    } else {
      canalRecomendado = canalAtual === 36 ? 149 : 36;
      motivo = `Canal ${canalRecomendado} selecionado para máxima largura de banda (80/160 MHz) sem restrições DFS de radar.`;
    }

    await this.genieacsService.setWifiConfig(id, band, { channel: canalRecomendado });

    return {
      ok: true,
      band,
      canalAnterior: canalAtual,
      canalNovo: canalRecomendado,
      motivo,
    };
  }

  async obterRadarPreditivo(): Promise<RespostaRadarPreditivo> {
    const cpes = await this.genieacsService.getDevices().catch(() => []);
    const onusSgp = await this.sgpService.listarOnusComTelemetria().catch(() => []);

    const alertas: AlertaRadarPreditivo[] = [];
    const agora = new Date().toISOString();

    // 1. Sentido da perda de cada ONU (Rx da ONU × Rx na OLT)
    const avaliadas = onusSgp.map((o: any) => ({
      o,
      analise: analisarSentidoOptico(leituraDoSgp(o)),
      chavePon: `${o.olt_name || 'OLT'}__${o.slot ?? 0}__${o.pon ?? 0}`,
    }));

    // 2. Mapeia CTOs atenuadas (descida ruim) para detecção de cluster
    const ctoContagem = new Map<string, number>();
    for (const { o, analise } of avaliadas) {
      if ((analise.sentido === 'ambos' || analise.sentido === 'so_descida') && o.cto) {
        ctoContagem.set(o.cto, (ctoContagem.get(o.cto) || 0) + 1);
      }
    }

    // 3. PON inteira com a perda no mesmo sentido: o defeito é o módulo da PON na OLT, não as casas.
    const ponsModulo = new Map(ponsComDefeitoDeModulo(avaliadas).map((p) => [p.chavePon, p]));
    for (const p of ponsModulo.values()) {
      const ex = avaliadas.find((x) => x.chavePon === p.chavePon)!.o;
      const subida = p.sentido === 'so_subida';
      alertas.push({
        id: `pon-modulo-${p.chavePon}`,
        tipo: 'modulo_pon',
        severidade: 'alta',
        clienteNome: `PON ${ex.slot ?? 0}/${ex.pon ?? 0} (${p.afetadas} de ${p.medidas} clientes)`,
        login: '-',
        equipamento: `Módulo da PON na OLT ${ex.olt_name || '-'}`,
        oltNome: ex.olt_name,
        slot: ex.slot,
        pon: ex.pon,
        sentidoOptico: p.sentido,
        diagnostico: subida
          ? `${p.afetadas} de ${p.medidas} ONUs desta PON chegam fracas na OLT (subida) com a descida boa. Tantas ONUs com o laser gasto ao mesmo tempo é improvável: o receptor do módulo da PON na OLT está perdendo sensibilidade.`
          : `${p.afetadas} de ${p.medidas} ONUs desta PON recebem pouco sinal (descida) com a subida boa. O transmissor do módulo da PON na OLT está fraco.`,
        acaoSugerida: 'Medir a potência na saída da PON na OLT e trocar o módulo (SFP) da porta antes de abrir OS nas casas dos clientes.',
        levarEmCampo: 'Módulo SFP GPON reserva e power meter para a OLT. Não enviar técnicos às casas.',
        mensagemClienteSugerida: '',
        identificadoEm: agora,
      });
    }

    // 4. Avalia ONUs do SGP
    for (const { o, analise, chavePon } of avaliadas) {
      if (analise.sentido === 'ok' || analise.sentido === 'sem_dados') continue;
      // Já coberta pelo alerta do módulo da PON.
      if (ponsModulo.get(chavePon)?.sentido === analise.sentido) continue;

      const rx = o.info_rx ? parseFloat(o.info_rx) : null;
      const tx = o.info_tx ? parseFloat(o.info_tx) : null;
      const oltRx = o.info_olt_rx ? parseFloat(o.info_olt_rx) : null;
      const nome = o.service_cliente || 'Assinante';
      const msgCliente = `Olá ${nome}, identificamos preventivamente uma pequena oscilação no nível de sinal da fibra que atende seu endereço. Nossa equipe de engenharia já agendou uma verificação sem qualquer custo para garantir que sua internet continue 100% estável.`;
      const base = {
        clienteNome: nome,
        login: o.service_login || o.login || '-',
        contrato: o.service_contrato || o.contrato,
        equipamento: `${o.type || 'ONU'} (${o.phy_addr || 'SN'})`,
        sinalRxDbm: rx,
        sinalTxDbm: tx,
        sinalOltRxDbm: oltRx,
        oltNome: o.olt_name,
        slot: o.slot,
        pon: o.pon,
        cto: o.cto,
        ctoPorta: o.ctoport,
        sentidoOptico: analise.sentido,
        mensagemClienteSugerida: msgCliente,
        identificadoEm: o.info_date || agora,
      };

      if (analise.sentido === 'so_subida') {
        alertas.push({
          ...base,
          id: `sgp-onu-${o.id}`,
          tipo: 'subida_fraca',
          severidade: analise.gravidade === 'critica' ? 'critica' : 'alta',
          diagnostico: analise.diagnostico,
          acaoSugerida: analise.acao,
          levarEmCampo: analise.levar,
        });
        continue;
      }

      // Descida ruim (só ela ou os dois sentidos)
      const isCritico = analise.gravidade === 'critica';
      const totalNaMesmaCto = o.cto ? (ctoContagem.get(o.cto) || 0) : 1;
      const isCluster = totalNaMesmaCto >= 2;

      let tipo: TipoAlertaRadar = isCritico ? 'fibra_critica' : 'fibra_atencao';
      if (isCluster) tipo = 'cluster_cto';
      const severidade = isCritico ? 'critica' : isCluster ? 'alta' : 'media';

      let diagnostico = analise.diagnostico;
      let acaoSugerida = analise.acao;
      let levarEmCampo = analise.levar;

      if (isCluster) {
        diagnostico = `Múltiplos clientes (${totalNaMesmaCto}) atenuados na mesma caixa (${o.cto}). Provável problema no splitter óptico ou cabo de distribuição primário. ${analise.diagnostico}`;
        acaoSugerida = `Enviar equipe para auditar a CTO ${o.cto} e medir a potência de entrada no splitter antes de mexer nas residências dos clientes.`;
        levarEmCampo = 'Power meter, splitter reserva e kit de fusão para a CTO.';
      } else if (o.cto || o.ctoport) {
        acaoSugerida = `${analise.acao} CTO ${o.cto || '-'} (porta ${o.ctoport || '-'}).`;
      }

      alertas.push({ ...base, id: `sgp-onu-${o.id}`, tipo, severidade, diagnostico, acaoSugerida, levarEmCampo });
    }

    // 5. Quedas repetidas de um cliente só (a OLT só guarda a última; o histórico é do ACS)
    const repetidas = await this.historicoQuedas.onusComQuedasRepetidas();
    const onuPorId = new Map(onusSgp.map((o: any) => [String(o.id), o]));
    for (const r of repetidas) {
      const v = r.resumo.veredito!;
      const o: any = onuPorId.get(r.onuId) ?? {};
      const nome = o.service_cliente || r.cliente || 'Assinante';
      alertas.push({
        id: `quedas-${r.onuId}`,
        tipo: 'quedas_frequentes',
        severidade: r.resumo.isoladas >= 6 ? 'alta' : 'media',
        clienteNome: nome,
        login: o.service_login || r.login || '-',
        contrato: o.service_contrato || o.contrato,
        equipamento: `${o.type || 'ONU'} (${o.phy_addr || r.onuId})`,
        sinalRxDbm: o.info_rx ? parseFloat(o.info_rx) : null,
        sinalOltRxDbm: o.info_olt_rx ? parseFloat(o.info_olt_rx) : null,
        oltNome: o.olt_name ?? r.olt ?? undefined,
        slot: o.slot ?? r.slot ?? undefined,
        pon: o.pon ?? r.pon ?? undefined,
        cto: o.cto ?? r.cto ?? undefined,
        ctoPorta: o.ctoport,
        diagnostico: v.diagnostico,
        acaoSugerida: v.acao,
        levarEmCampo: v.causa === 'energia' ? `Fonte reserva da ONU. ${v.evitar}` : v.causa === 'fibra' ? `Kit de limpeza e conectores de campo. ${v.evitar}` : v.evitar,
        mensagemClienteSugerida: v.causa === 'energia'
          ? `Olá ${nome}! Vimos que o seu equipamento de internet desligou algumas vezes nos últimos dias por falta de energia, só na sua casa. Ele está ligado numa extensão ou filtro de linha? Se puder, ligue direto na tomada. Se continuar, trocamos a fonte sem custo.`
          : `Olá ${nome}! Vimos que a sua conexão caiu algumas vezes nos últimos dias. Vamos agendar uma revisão rápida dos conectores, sem custo, para deixar tudo estável.`,
        identificadoEm: r.resumo.ultimaEm || agora,
      });
    }

    // 6. ONU online na OLT, mas o roteador sumiu do ACS: o defeito é o roteador, não a fibra.
    const sumidos = encontrarSumidosDoAcs(onusSgp, cpes).slice(0, 60);
    const pppoe = await mapComLimite(sumidos, 5, async (s) =>
      (await this.sgpService.clienteDoRoteador(s.cpe as CpeDevice).catch(() => null))?.cliente?.online ?? null,
    );
    sumidos.forEach((s, i) => {
      const o: any = s.onu;
      const c = s.cpe as CpeDevice;
      const v = vereditoSumido(s.casouPor, pppoe[i]);
      const nome = o.service_cliente || c.subscriberName || c.pppoeUsername || 'Assinante';
      alertas.push({
        id: `sem-acs-${c.id}`,
        tipo: 'roteador_sem_acs',
        severidade: v.gravidade,
        clienteNome: nome,
        login: o.service_login || c.pppoeUsername || '-',
        contrato: o.service_contrato || o.contrato,
        equipamento: `${c.manufacturer} ${c.modelName} (sem contato desde ${c.lastInform ? new Date(c.lastInform).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-'})`,
        cpeId: c.id,
        sinalRxDbm: o.info_rx ? parseFloat(o.info_rx) : null,
        sinalOltRxDbm: o.info_olt_rx ? parseFloat(o.info_olt_rx) : null,
        oltNome: o.olt_name,
        slot: o.slot,
        pon: o.pon,
        cto: o.cto,
        ctoPorta: o.ctoport,
        diagnostico: v.diagnostico,
        acaoSugerida: v.acao,
        levarEmCampo: v.evitar,
        mensagemClienteSugerida: pppoe[i] === true
          ? ''
          : `Olá ${nome}! Vimos que o seu roteador parou de responder, mas a fibra está funcionando. Pode tirar o roteador da tomada por 10 segundos e ligar de novo? Confira também se o cabo entre os aparelhos está bem encaixado.`,
        identificadoEm: c.lastInform || agora,
      });
    });

    // 7. Avalia CPEs do ACS (Wi-Fi e saturação)
    for (const c of cpes) {
      if (c.wifi && c.wifi.length > 0) {
        for (const w of c.wifi) {
          if (w.band === '2.4GHz' && w.enabled) {
            const ch = typeof w.channel === 'number' ? w.channel : 0;
            const isCanalPoluido = ch > 0 && ch !== 1 && ch !== 6 && ch !== 11;
            const hostsCount = c.hosts?.filter((h) => h.active).length || 0;

            if (isCanalPoluido || (w.connectedClientsCount || 0) >= 12) {
              alertas.push({
                id: `cpe-wifi-${c.id}-${w.index}`,
                tipo: 'wifi_poluido',
                severidade: isCanalPoluido ? 'alta' : 'media',
                clienteNome: c.subscriberName || c.pppoeUsername || 'Cliente ACS',
                login: c.pppoeUsername || '-',
                equipamento: `${c.manufacturer} ${c.modelName}`,
                cpeId: c.id,
                diagnostico: isCanalPoluido
                  ? `Rede 2.4 GHz configurada no Canal ${ch} (canal sobreposto não-padrão). Alto índice de colisão de pacotes com redes vizinhas.`
                  : `Rede 2.4 GHz com alta densidade (${w.connectedClientsCount || hostsCount} dispositivos conectados simultâneos). Risco de travamento de throughput.`,
                acaoSugerida: isCanalPoluido
                  ? `Trocar canal 2.4 GHz imediatamente para canal não-sobreposto (1, 6 ou 11) via CITacs.`
                  : `Habilitar Band Steering ou migrar dispositivos com suporte a 5 GHz para a rede de alta velocidade.`,
                mensagemClienteSugerida: `Olá! Notamos que o canal Wi-Fi do seu roteador está sofrendo interferência de redes vizinhas. Realizamos um ajuste automático de frequência para melhorar o alcance e a velocidade no seu celular.`,
                identificadoEm: agora,
              });
            }
          }
        }
      }
    }

    const ordem: Record<string, number> = { critica: 0, alta: 1, media: 2 };
    alertas.sort((a, b) => {
      const diff = ordem[a.severidade] - ordem[b.severidade];
      if (diff !== 0) return diff;
      return (a.sinalRxDbm ?? 0) - (b.sinalRxDbm ?? 0);
    });

    const criticos = alertas.filter((a) => a.severidade === 'critica').length;
    const atencao = alertas.filter((a) => a.severidade === 'alta' && a.tipo !== 'cluster_cto').length;
    const clustersCto = alertas.filter((a) => a.tipo === 'cluster_cto').length;
    const problemasWifi = alertas.filter((a) => a.tipo === 'wifi_poluido').length;

    return {
      resumo: {
        totalEmRisco: alertas.length,
        criticos,
        atencao,
        clustersCto,
        problemasWifi,
        geradoEm: agora,
      },
      alertas: alertas.slice(0, 100),
    };
  }

  /**
   * Guardião de Quedas em Massa / Rompimento de Fibra:
   * Identifica portas PON e caixas CTOs onde múltiplos clientes caíram simultaneamente.
   */
  async detectarIncidentesFibra(): Promise<IncidenteFibra[]> {
    const onus = await this.sgpService.listarOnusComTelemetria();
    if (!onus || onus.length === 0) return [];

    // Filtra ONUs caídas (sem sinal / -40 dBm / 0 dBm ou offline)
    const onusCaidas = onus.filter((o: any) => {
      const rx = o.info_rx ? parseFloat(o.info_rx) : null;
      return rx === null || rx <= -38 || rx === 0;
    });

    // Total de ONUs por PON e PONs por OLT, para saber se a PON (ou a OLT) caiu inteira.
    const chaveDe = (o: any) => `${o.olt_name || 'OLT-Principal'}__slot_${o.slot ?? 0}__pon_${o.pon ?? 0}`;
    const totalPorPon = new Map<string, number>();
    for (const o of onus) totalPorPon.set(chaveDe(o), (totalPorPon.get(chaveDe(o)) || 0) + 1);
    const caidasPorPon = new Map<string, number>();
    for (const o of onusCaidas) caidasPorPon.set(chaveDe(o), (caidasPorPon.get(chaveDe(o)) || 0) + 1);
    const ponsPorOlt = new Map<string, { total: number; inteiras: number }>();
    for (const [chave, total] of totalPorPon) {
      const olt = chave.split('__')[0];
      const g = ponsPorOlt.get(olt) ?? { total: 0, inteiras: 0 };
      g.total++;
      if (ponInteira(caidasPorPon.get(chave) || 0, total)) g.inteiras++;
      ponsPorOlt.set(olt, g);
    }

    // Agrupa por OLT + Slot + PON
    const gruposPon = new Map<string, any[]>();
    for (const onu of onusCaidas) {
      const olt = onu.olt_name || 'OLT-Principal';
      const slot = onu.slot ?? 0;
      const pon = onu.pon ?? 0;
      const chave = `${olt}__slot_${slot}__pon_${pon}`;
      if (!gruposPon.has(chave)) gruposPon.set(chave, []);
      gruposPon.get(chave)!.push(onu);
    }

    const incidentes: IncidenteFibra[] = [];
    const agora = new Date().toISOString();

    // Gatilho: 3 ou mais clientes caídos na mesma porta PON
    const gruposAlvo = [...gruposPon.entries()].filter(([, lista]) => lista.length >= 3);

    // Causa da queda (Dying Gasp x LOS) só das ONUs desses grupos, 5 consultas por vez e com teto,
    // para uma queda grande não derrubar o SGP/OLT de consultas.
    const MAX_CONSULTAS = 300;
    const idsParaConsultar = [...new Set(gruposAlvo.flatMap(([, l]) => l.map((o: any) => o.id)).filter((id) => id != null))]
      .slice(0, MAX_CONSULTAS);
    const causas = new Map<string, CausaQuedaInfo>();
    await mapComLimite(idsParaConsultar, 5, async (id) => {
      causas.set(String(id), await this.sgpService.causaQuedaOnu(id));
    });

    for (const [chave, lista] of gruposAlvo) {
      const [oltNome, slotStr, ponStr] = chave.split('__');
      const slot = parseInt(slotStr.replace('slot_', ''), 10) || 0;
      const pon = parseInt(ponStr.replace('pon_', ''), 10) || 0;

      const ctosAfetadas = [...new Set(lista.map((o: any) => o.cto).filter(Boolean))] as string[];

      const contagem = contagemVazia();
      const clientes = lista.map((o: any) => {
        const c = causas.get(String(o.id));
        const causaQueda: CausaQuedaOnu = c?.causa ?? 'desconhecida';
        contagem[causaQueda]++;
        return {
          nome: o.service_cliente || 'Assinante NetGo',
          login: o.service_login || o.login || '-',
          contrato: o.service_contrato || o.contrato,
          cto: o.cto,
          sinalAnteriorRx: o.info_rx ? parseFloat(o.info_rx) : null,
          causaQueda,
          motivoQuedaBruto: c?.motivoBruto ?? null,
          ultimaQuedaEm: c?.ultimaQuedaEm ?? null,
        };
      });

      const totalNaPon = totalPorPon.get(chave) || lista.length;
      const olt = ponsPorOlt.get(oltNome) ?? { total: 1, inteiras: 0 };
      const { tipo, probabilidade, misto } = refinarPorAlcance(decidirTipoIncidente(contagem, ctosAfetadas.length), {
        caidas: lista.length,
        totalNaPon,
        ponsInteirasNaOlt: olt.inteiras,
        totalPonsNaOlt: olt.total,
      });

      // Início: a queda mais antiga que a OLT informou; senão, a data da leitura no SGP.
      const horasQueda = clientes.map((c) => c.ultimaQuedaEm).filter(Boolean).map((h) => Date.parse(h as string));
      const horarioInicio = horasQueda.length
        ? new Date(Math.min(...horasQueda)).toISOString()
        : lista[0]?.info_date && Number.isFinite(Date.parse(lista[0].info_date))
          ? new Date(lista[0].info_date).toISOString()
          : agora;

      const ctosTxt = ctosAfetadas.slice(0, 3).join(', ') || 'N/A';
      const resumoCausas = `Causa na OLT: ${contagem.energia} Dying Gasp (energia), ${contagem.fibra} LOS (fibra)` +
        (contagem.manual ? `, ${contagem.manual} ação manual` : '') +
        (contagem.desconhecida ? `, ${contagem.desconhecida} sem causa` : '') + '.';

      let diagnosticoIa: string;
      let acaoRecomendadaFusao: string;

      if (tipo === 'QUEDA_ENERGIA') {
        const longa = horasQueda.length > 0 && Date.now() - Math.min(...horasQueda) > ENERGIA_LIMITE_MS;
        diagnosticoIa = `QUEDA DE ENERGIA NA REGIÃO: ${contagem.energia} de ${lista.length} ONUs da PON ${pon} (OLT ${oltNome}) avisaram a OLT com Dying Gasp antes de apagar, em ${ctosAfetadas.length} CTO(s) (${ctosTxt}). A fibra estava íntegra quando caíram.`;
        acaoRecomendadaFusao = 'Não despachar equipe de fusão. Confirmar falta de energia com a concessionária ou com clientes da região e aguardar o retorno da luz.';
        if (longa) {
          diagnosticoIa += ' A queda passa de 2 horas.';
          acaoRecomendadaFusao += ' Como já passou de 2 horas: se a luz já voltou na região e as ONUs continuam caídas, tratar como possível rompimento (poste ou árvore pode ter levado o cabo junto).';
        }
      } else if (tipo === 'FALHA_OLT') {
        diagnosticoIa = `OLT ${oltNome} INTEIRA FORA: todas as ${olt.total} PONs desta OLT perderam (quase) todas as ONUs ao mesmo tempo. Não é a rede externa: é a OLT, a energia do POP ou o cabo que sai do POP.`;
        acaoRecomendadaFusao = `Checar a OLT ${oltNome} e a energia/nobreak do POP antes de qualquer equipe de rua. Se a OLT estiver de pé, conferir o cabo que sai do POP (DIO e primeiros metros).`;
      } else if (tipo === 'FALHA_PORTA_PON') {
        diagnosticoIa = `PON ${slot}/${pon} INTEIRA SEM SINAL: ${lista.length} de ${totalNaPon} ONUs da PON caíram juntas, em ${ctosAfetadas.length} CTO(s) (${ctosTxt}). O defeito está antes do primeiro splitter: porta/módulo SFP da PON na OLT ${oltNome}, cordão no DIO ou tronco antes do splitter primário.`;
        acaoRecomendadaFusao = `Primeiro, na central: ver alarmes da porta ${slot}/${pon} na OLT, medir a potência de saída e trocar o SFP/cordão se precisar (resolve em minutos). Só depois mandar equipe com OTDR no tronco até o splitter primário.`;
      } else if (tipo === 'ROMPIMENTO_CABO') {
        diagnosticoIa = `ALERTA DE CORTE DE FIBRA: ${lista.length} clientes sem sinal óptico espalhados em ${ctosAfetadas.length} caixas CTOs (${ctosTxt}). O padrão indica rompimento no cabo troncal da porta PON ${pon} da OLT ${oltNome}.`;
        acaoRecomendadaFusao = `Despachar equipe de fusão com OTDR na rota da OLT ${oltNome} (Slot ${slot}/PON ${pon}). Iniciar disparo a partir do DIO da central para localizar distância exata do corte em metros.`;
      } else if (tipo === 'FALHA_CTO') {
        diagnosticoIa = `FALHA CONCENTRADA NA CTO: ${lista.length} clientes caídos exclusivamente na caixa ${ctosAfetadas[0] || 'N/A'}. Causa provável: splitter secundário danificado, conector primário solto ou corte do ramal de atendimento da caixa.`;
        acaoRecomendadaFusao = `Despachar técnico de campo diretamente até a caixa ${ctosAfetadas[0] || 'CTO'} para inspeção do conector de entrada e teste de potência com Power Meter.`;
      } else {
        diagnosticoIa = `QUEDA NA PON ${pon} (OLT ${oltNome}): ${lista.length} clientes caídos em ${ctosAfetadas.length} CTO(s) (${ctosTxt}), sem causa predominante na OLT.`;
        acaoRecomendadaFusao = `Conferir alarmes da PON ${pon} na OLT ${oltNome} e confirmar energia na região antes de despachar equipe.`;
      }

      if (misto) {
        diagnosticoIa += ' Há quedas por energia e por fibra na mesma PON: pode ser poste ou árvore que derrubou energia e cabo juntos.';
      }
      diagnosticoIa += ` ${resumoCausas}`;

      incidentes.push({
        id: `incidente-${chave}-${Date.now().toString(36)}`,
        oltNome,
        slot,
        pon,
        ctosAfetadas,
        totalClientesAfetados: lista.length,
        totalOnusNaPon: totalNaPon,
        clientes,
        tipo,
        probabilidadeRompimento: probabilidade,
        contagemCausas: contagem,
        horarioInicio,
        status: 'EM_ANDAMENTO',
        diagnosticoIa,
        acaoRecomendadaFusao,
      });
    }

    // Ordena pelo maior número de clientes afetados primeiro
    incidentes.sort((a, b) => b.totalClientesAfetados - a.totalClientesAfetados);
    return incidentes;
  }

  /**
   * Auditoria de Comodato & CPEs Fantasma:
   * Cruza a base ACS com o SGP para flagrar divergências de patrimônio e clientes cancelados ainda ativos.
   */
  async auditarComodatosFantasma(): Promise<CpeFantasmaAlerta[]> {
    const devices = await this.genieacsService.getDevices();
    const alertas: CpeFantasmaAlerta[] = [];
    const agora = new Date().toISOString();

    for (const c of devices) {
      if (!c.pppoeUsername) continue;

      try {
        const vinculo = await this.sgpService.clienteDoRoteador(c);
        if (vinculo.cliente) {
          const cli = vinculo.cliente;
          // Verifica se o contrato consta como cancelado no SGP mas ainda está discando
          if (cli.status && (cli.status.toLowerCase().includes('cancelado') || cli.status.toLowerCase().includes('inativo'))) {
            alertas.push({
              id: `fantasma-cancelado-${c.id}`,
              tipo: 'CLIENTE_CANCELADO_ATIVO',
              serialAcs: c.serialNumber,
              macAcs: c.macAddress,
              fabricante: c.manufacturer,
              modelo: c.modelName,
              loginPppoe: c.pppoeUsername,
              clienteSgpNome: cli.nome,
              contratoId: cli.contrato,
              contratoStatus: cli.status,
              identificadoEm: agora,
              detalhes: `Assinante com contrato ${cli.status} no SGP ainda está conectado e gerando tráfego na rede! Equipamento em risco de perda patrimonial.`,
            });
          }
        }
      } catch {}
    }

    return alertas;
  }

  /**
   * Diagnóstico Completo de Linha TR-143 (Speedtest + Ping):
   * Compara com a velocidade do plano no SGP e gera veredito Copilot IA.
   */
  async obterDiagnosticoLinhaTr143(cpeId: string): Promise<any> {
    const [cpe, ping, speed] = await Promise.all([
      this.genieacsService.getDeviceById(cpeId),
      this.genieacsService.getPingDiagnostics(cpeId).catch(() => null),
      this.genieacsService.getSpeedtestDiagnostics(cpeId).catch(() => null),
    ]);

    let planoMbps: number | undefined;
    if (cpe) {
      planoMbps = await this.sgpService.planoMbpsDoCpe(cpe).catch(() => undefined);
    }

    let atingimentoPct: number | undefined;
    if (speed && speed.speedMbps && planoMbps && planoMbps > 0) {
      atingimentoPct = Math.round((speed.speedMbps / planoMbps) * 100);
    }

    let vereditoIa = 'Aguardando execução dos testes de linha.';
    if (speed?.speedMbps && planoMbps) {
      if (speed.speedMbps >= planoMbps * 0.8) {
        vereditoIa = `✅ FIBRA E PORTA WAN EXCELENTES: Aferidos ${speed.speedMbps} Mbps direto na ONT (${atingimentoPct}% do plano de ${planoMbps} Mbps). Qualquer queixa de lentidão é originada no alcance Wi-Fi ou dispositivo móvel do cliente.`;
      } else {
        vereditoIa = `⚠️ GARGALO NO ENLACE: Aferidos ${speed.speedMbps} Mbps abaixo do plano contratado (${planoMbps} Mbps). Verificar saturação do perfil de tráfego na OLT ou limitação de porta Ethernet.`;
      }
    } else if (ping && ping.host) {
      if (ping.packetLossPercent === 0) {
        vereditoIa = `✅ LATÊNCIA ESTÁVEL: 0% de perda de pacotes e latência média de ${ping.averageResponseTimeMs}ms para o destino ${ping.host}. Rota de internet íntegra.`;
      } else {
        vereditoIa = `⚠️ OSCILAÇÃO DETECTADA: ${ping.packetLossPercent}% de perda de pacotes para o host ${ping.host}. Verificar rota de trânsito IP ou instabilidade óptica.`;
      }
    }

    return {
      cpeId,
      planoContratadoMbps: planoMbps,
      ping,
      speedtest: speed,
      atingimentoPlanoPct: atingimentoPct,
      vereditoIa,
    };
  }
}

