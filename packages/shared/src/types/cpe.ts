export interface OpticalPower {
  rxDbm: number | null;
  txDbm: number | null;
  status: 'optimal' | 'warning' | 'critical' | 'unknown';
  voltage?: number;
  biasCurrent?: number;
  temperature?: number;
}

export interface WifiRadio {
  index: number;
  band: '2.4GHz' | '5GHz' | '6GHz';
  ssid: string;
  enabled: boolean;
  channel: number | 'auto';
  channelBandwidth?: string;
  securityMode?: string;
  connectedClientsCount?: number;
}

export interface WanInterface {
  name: string;
  type: 'PPPoE' | 'IPoE' | 'Bridge';
  ipAddress?: string;
  macAddress?: string;
  uptimeSeconds?: number;
  status: 'Connected' | 'Disconnected' | 'Connecting';
}

export interface LanDevice {
  ipAddress: string;
  macAddress: string;
  hostName?: string;
  interfaceType: 'Ethernet' | 'Wi-Fi 2.4GHz' | 'Wi-Fi 5GHz' | 'Wi-Fi' | 'Outro';
  active: boolean;
  leaseTimeRemaining?: number;
  vendorClass?: string;
}

export interface CpeDevice {
  id: string; // GenieACS _id (ex: 00259E-HG8145V5-...)
  serialNumber: string;
  manufacturer: string;
  modelName: string;
  softwareVersion: string;
  hardwareVersion?: string;
  macAddress?: string;
  ipAddress?: string;
  pppoeUsername?: string;
  subscriberName?: string;
  online: boolean;
  lastInform: string; // ISO date
  registeredAt: string; // ISO date
  optical?: OpticalPower;
  wifi?: WifiRadio[];
  wan?: WanInterface[];
  hosts?: LanDevice[];
  tenantId?: string;
}

export interface PingDiagnosticResult {
  state: string;
  host: string;
  successCount: number;
  failureCount: number;
  averageResponseTimeMs: number;
  minimumResponseTimeMs: number;
  maximumResponseTimeMs: number;
  packetLossPercent: number;
}

export interface OnuBridgeTelemetry {
  encontrado: boolean;
  isBridge: boolean;
  onuId?: number;
  modelo?: string;
  fabricante?: string;
  serial?: string;
  serialFormatado?: string;
  oltNome?: string;
  slot?: number;
  pon?: number;
  onuid?: number;
  vlan?: number;
  cto?: string;
  ctoPorta?: number;
  status?: string;
  sinalRxDbm?: number | null;
  sinalTxDbm?: number | null;
  sinalOltRxDbm?: number | null;
  distanciaMetros?: number | null;
  temperaturaC?: number | null;
  voltagemV?: number | null;
  /** Corrente do laser em mA (sobe quando o laser envelhece). */
  biasMa?: number | null;
  /** Temperatura, tensão ou laser fora do normal. */
  saude?: AchadoSaudeOnu[];
  tempoOnline?: string | null;
  ultimoMotivoQueda?: string | null;
  /** Causa classificada a partir de ultimoMotivoQueda (energia = Dying Gasp, fibra = LOS). */
  causaQueda?: CausaQuedaOnu | null;
  /** Em qual sentido da fibra está a perda (Rx da ONU × Rx na OLT) e o que levar em campo. */
  analiseOptica?: AnaliseSentidoOptico | null;
  /** Quedas desta ONU nos últimos dias, guardadas pelo ACS (a OLT só informa a última). */
  quedasRecentes?: ResumoQuedasOnu | null;
  atualizadoEm?: string | null;
}

export interface AchadoSaudeOnu {
  tipo: 'temperatura' | 'tensao' | 'laser';
  gravidade: 'critica' | 'alta';
  diagnostico: string;
  acao: string;
}

export interface ResumoQuedasOnu {
  janelaDias: number;
  total: number;
  /** Quedas em que nenhum vizinho da mesma PON caiu perto do mesmo horário. */
  isoladas: number;
  energiaIsoladas: number;
  fibraIsoladas: number;
  ultimaEm: string | null;
  /** Quedas isoladas o bastante para indicar problema na casa do cliente. */
  repetida: boolean;
  veredito: {
    causa: 'energia' | 'fibra' | 'mista' | 'desconhecida';
    diagnostico: string;
    acao: string;
    evitar: string;
  } | null;
}

/**
 * Sentido da perda óptica.
 * ambos: caminho da fibra (drop, conector, CTO).
 * so_subida: só o Rx na OLT ruim (laser da ONU fraco).
 * so_descida: só o Rx da ONU ruim (dobra/curva no drop).
 */
export type SentidoOptico = 'ok' | 'ambos' | 'so_subida' | 'so_descida' | 'sem_dados';

export interface AnaliseSentidoOptico {
  sentido: SentidoOptico;
  /** true quando os dois sentidos foram medidos; sem isso, "só um sentido" é palpite. */
  comparado: boolean;
  gravidade: 'critica' | 'alta' | null;
  diagnostico: string;
  acao: string;
  /** O que o técnico deve levar (ex.: ONU reserva x máquina de fusão). */
  levar: string;
}

export type CpeCommandType =
  | 'reboot'
  | 'factoryReset'
  | 'refreshParameters'
  | 'setParameterValues'
  | 'wifiConfig'
  | 'pingDiagnostic';

export type TipoAlertaRadar =
  | 'fibra_critica'
  | 'fibra_atencao'
  | 'cluster_cto'
  | 'wifi_poluido'
  | 'quedas_frequentes'
  /** Só a subida ruim (Rx na OLT): laser da ONU fraco. */
  | 'subida_fraca'
  /** Muitas ONUs da mesma PON com a perda no mesmo sentido: módulo da PON na OLT. */
  | 'modulo_pon'
  /** ONU online na OLT, mas o roteador parou de falar com o ACS. */
  | 'roteador_sem_acs';

export interface AlertaRadarPreditivo {
  id: string;
  tipo: TipoAlertaRadar;
  severidade: 'critica' | 'alta' | 'media';
  clienteNome: string;
  login: string;
  contrato?: string | number;
  equipamento: string;
  cpeId?: string;
  sinalRxDbm?: number | null;
  sinalTxDbm?: number | null;
  sinalOltRxDbm?: number | null;
  oltNome?: string;
  slot?: number;
  pon?: number;
  cto?: string;
  ctoPorta?: number;
  sentidoOptico?: SentidoOptico;
  /** O que o técnico deve levar para esta visita. */
  levarEmCampo?: string;
  diagnostico: string;
  acaoSugerida: string;
  mensagemClienteSugerida: string;
  identificadoEm: string;
}

export interface ResumoRadarPreditivo {
  totalEmRisco: number;
  criticos: number;
  atencao: number;
  clustersCto: number;
  problemasWifi: number;
  geradoEm: string;
}

export interface RespostaRadarPreditivo {
  resumo: ResumoRadarPreditivo;
  alertas: AlertaRadarPreditivo[];
}

export interface ZtpProvisionInfo {
  autorizado: boolean;
  motivo?: string;
  serial?: string;
  mac?: string;
  clienteNome?: string;
  contratoId?: number | string;
  pppoeLogin?: string;
  pppoeSenha?: string;
  vlan?: number;
  wifiSsid?: string;
  wifiSenha?: string;
  plano?: string;
  oltNome?: string;
  cto?: string;
}

export interface ZtpRegistroLog {
  id: number | string;
  serial: string;
  mac?: string;
  fabricante?: string;
  modelo?: string;
  clienteNome?: string;
  contratoId?: string;
  pppoeLogin?: string;
  vlan?: number;
  wifiSsid?: string;
  status: 'SUCESSO' | 'PENDENTE_SGP' | 'ERRO';
  detalhes?: string;
  criadoEm: string;
}

// ── Quedas em massa (Radar) ─────────────────────────────────────────────────

/**
 * Causa da última queda da ONU, como a OLT informa.
 * energia: Dying Gasp (a ONU avisou a OLT antes de apagar).
 * fibra: LOS/LOSi/LOFi e afins (sumiu sem aviso: cabo, drop ou conector).
 * manual: desativada, reiniciada ou reprovisionada pelo operador.
 */
export type CausaQuedaOnu = 'energia' | 'fibra' | 'manual' | 'desconhecida';

export interface ClienteIncidente {
  nome: string;
  login: string;
  contrato?: string | number;
  cto?: string;
  sinalAnteriorRx: number | null;
  causaQueda?: CausaQuedaOnu;
  /** Texto da OLT, como veio (ex.: "dying-gasp", "LOSi"). */
  motivoQuedaBruto?: string | null;
  /** Momento da última queda informado pela OLT, quando houver. */
  ultimaQuedaEm?: string | null;
}

/**
 * ROMPIMENTO_CABO: várias CTOs da mesma PON sem sinal (tronco).
 * FALHA_CTO: queda concentrada numa CTO (splitter, conector, ramal).
 * QUEDA_ENERGIA: a maioria caiu com Dying Gasp (falta de luz na região).
 * QUEDA_PON: sem causa conhecida suficiente para separar.
 * FALHA_PORTA_PON: (quase) todas as ONUs da PON caíram: porta/SFP da OLT, DIO ou tronco antes do splitter primário.
 * FALHA_OLT: todas as PONs da OLT caíram juntas: OLT ou POP.
 */
export type TipoIncidenteFibra = 'ROMPIMENTO_CABO' | 'FALHA_CTO' | 'QUEDA_ENERGIA' | 'QUEDA_PON' | 'FALHA_PORTA_PON' | 'FALHA_OLT';

export interface IncidenteFibra {
  id: string;
  oltNome: string;
  slot: number;
  pon: number;
  ctosAfetadas: string[];
  totalClientesAfetados: number;
  /** Todas as ONUs desta PON na lista do SGP (para ver se a PON caiu inteira). */
  totalOnusNaPon?: number;
  clientes: ClienteIncidente[];
  tipo: TipoIncidenteFibra;
  /** Confiança (0–100) no tipo apontado. */
  probabilidadeRompimento: number;
  contagemCausas: Record<CausaQuedaOnu, number>;
  horarioInicio: string;
  status: 'EM_ANDAMENTO' | 'RESOLVIDO';
  diagnosticoIa: string;
  acaoRecomendadaFusao: string;
}

export interface CpeFantasmaAlerta {
  id: string;
  tipo: 'CLIENTE_CANCELADO_ATIVO';
  serialAcs?: string;
  macAcs?: string;
  fabricante?: string;
  modelo?: string;
  loginPppoe?: string;
  clienteSgpNome?: string;
  contratoId?: string | number | null;
  contratoStatus?: string;
  identificadoEm: string;
  detalhes: string;
}
