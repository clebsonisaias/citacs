import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import { ZtpProvisionInfo, ZtpRegistroLog } from '@citacs/shared';
import { SgpService } from '../sgp/sgp.service';
import { GenieacsService } from '../genieacs/genieacs.service';
import { senhaWifiAleatoria } from './ztp-util';
import { viaFuncao } from '../lgpd/lgpd-util';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ztp_logs (
  id serial PRIMARY KEY,
  serial text NOT NULL,
  mac text,
  fabricante text,
  modelo text,
  cliente_nome text,
  contrato_id text,
  pppoe_login text,
  vlan int,
  wifi_ssid text,
  status text NOT NULL,
  detalhes text,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ztp_logs_serial ON ztp_logs(serial);
CREATE INDEX IF NOT EXISTS idx_ztp_logs_criado_em ON ztp_logs(criado_em DESC);
`;

@Injectable()
export class ZtpService implements OnModuleDestroy {
  private readonly logger = new Logger(ZtpService.name);
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
  private pronto?: Promise<void>;

  constructor(
    private readonly sgpService: SgpService,
    private readonly genieacsService: GenieacsService,
  ) {}

  private db() {
    return (this.pronto ??= this.pool.query(SCHEMA).then(
      () => undefined,
      (e) => {
        this.pronto = undefined;
        // Usuário só DML (M5): sem permissão de DDL, as tabelas já existem por migration.
        if (/permission denied|insufficient privilege|must be owner/i.test((e as Error).message)) {
          this.logger.warn('Sem permissão de DDL no banco — assumindo tabelas criadas por migration (M5).');
          return undefined;
        }
        throw e;
      },
    ));
  }

  async onModuleDestroy() {
    await this.pool.end().catch(() => undefined);
  }

  /**
   * Resolve credenciais de auto-provisionamento Zero-Touch quando a ONT conecta no ACS.
   */
  async resolverProvisao(params: {
    serial: string;
    mac?: string;
    fabricante?: string;
    modelo?: string;
  }): Promise<ZtpProvisionInfo> {
    await this.db();
    const rawSerial = (params.serial || '').trim();
    const rawMac = (params.mac || '').replace(/[:-]/g, '').toLowerCase().trim();
    const serialLimpo = rawSerial.replace(/[:-]/g, '').toUpperCase();

    this.logger.log(`[ZTP] Requisição de provisionamento recebida - Serial: ${rawSerial}, MAC: ${rawMac || 'N/A'}`);

    // Busca nas ONUs autorizadas do SGP
    const onus = await this.sgpService.listarOnusComTelemetria();

    let onuEncontrada: any = null;

    if (onus && onus.length > 0) {
      onuEncontrada = onus.find((onu: any) => {
        const phy = String(onu.phy_addr || '').replace(/[:-]/g, '').toUpperCase();
        if (!phy) return false;

        // Compara direto se o phy_addr bate com o serial
        if (phy === serialLimpo) return true;

        // Decodifica se for hex (ex: 48575443... -> HWTC...): só vale igualdade exata.
        let decoded = '';
        if (phy.length >= 8) {
          try {
            decoded = Buffer.from(phy.slice(0, 8), 'hex').toString('utf8').toUpperCase() + phy.slice(8);
          } catch {}
        }

        // C1: sem casamento difuso (includes/endsWith). Serial parcial facilitava
        // enumerar ONUs; agora só vale o serial exato (ou o MAC conferido abaixo).
        if (decoded && decoded === serialLimpo) {
          return true;
        }

        // Se passou MAC, compara com o phy_addr ou campos de mac
        if (rawMac) {
          const phyMac = phy.toLowerCase();
          if (phyMac === rawMac) return true;
        }

        return false;
      });
    }

    // Se NÃO achou a ONU no SGP (o instalador ainda não autorizou ou serial incorreto)
    if (!onuEncontrada || !onuEncontrada.service_login) {
      this.logger.warn(`[ZTP] Serial ${rawSerial} não localizado ou sem login no SGP FTTX`);

      await this.pool.query(
        `INSERT INTO ztp_logs (serial, mac, fabricante, modelo, status, detalhes)
         VALUES ($1, $2, $3, $4, 'PENDENTE_SGP', $5)`,
        [
          rawSerial,
          params.mac || null,
          params.fabricante || null,
          params.modelo || null,
          'Equipamento conectado ao ACS mas ainda não autorizado no contrato no SGP FTTX',
        ],
      ).catch(() => undefined);

      return {
        autorizado: false,
        motivo: 'ONT conectada ao ACS, aguardando autorização no SGP FTTX',
        serial: rawSerial,
        mac: params.mac,
      };
    }

    // Achou a ONU autorizada no SGP!
    const login = onuEncontrada.service_login.trim();
    const clienteNome = onuEncontrada.service_cliente || 'Cliente CITmax';
    const contratoId = onuEncontrada.service_contrato || onuEncontrada.contrato;
    const vlan = onuEncontrada.vlan ? Number(onuEncontrada.vlan) : undefined;
    const oltNome = onuEncontrada.olt_name;
    const cto = onuEncontrada.cto;

    // Busca detalhes completos do contrato e senha PPPoE no SGP URA.
    // F1: sem senha PPPoE padrão ('123') e sem senha de Wi-Fi previsível.
    let pppoeSenha = '';
    let wifiSsid = `Maxxi_${clienteNome.split(' ')[0]}`;
    let wifiSenha = '';

    try {
      const url = process.env.SGP_URL || 'https://conect.sgp.net.br';
      const app = process.env.SGP_APP || '';
      const token = process.env.SGP_TOKEN || '';

      const form = new FormData();
      form.set('app', app);
      form.set('token', token);
      form.set('login', login);

      const r = await fetch(`${url}/api/ura/consultacliente/`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(10_000),
      });

      if (r.ok) {
        const d: any = await r.json();
        const contrato = d?.contratos?.[0];
        if (contrato) {
          if (contrato.servico_senha) {
            pppoeSenha = contrato.servico_senha;
          }
          if (contrato.servico_wifi_ssid) {
            wifiSsid = contrato.servico_wifi_ssid;
          }
          if (contrato.servico_wifi_password) {
            wifiSenha = contrato.servico_wifi_password;
          }
        }
      }
    } catch (e) {
      this.logger.warn(`[ZTP] Falha ao consultar senha PPPoE detalhada do login ${login}: ${(e as Error).message}`);
    }

    // Sem a senha PPPoE real não provisiona: a ONT ficaria com uma senha errada e conhecida.
    if (!pppoeSenha) {
      await this.pool
        .query(
          `INSERT INTO ztp_logs (serial, mac, fabricante, modelo, cliente_nome, contrato_id, pppoe_login, status, detalhes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDENTE_SGP', $8)`,
          [
            rawSerial,
            params.mac || null,
            params.fabricante || null,
            params.modelo || null,
            clienteNome,
            contratoId ? String(contratoId) : null,
            login,
            'SGP não devolveu a senha PPPoE do contrato (o GenieACS tenta de novo no próximo boot/inform)',
          ],
        )
        .catch(() => undefined);
      return { autorizado: false, motivo: 'Senha PPPoE indisponível no SGP; tente de novo em instantes', serial: rawSerial, mac: params.mac };
    }

    // Sem senha no SGP: aleatória. Ninguém fica sabendo dela de propósito — o técnico
    // define a senha do cliente pelo painel na instalação (regra da NetGo).
    if (!wifiSenha) {
      wifiSenha = senhaWifiAleatoria();
    }

    // Registra o sucesso no banco de auditoria ZTP
    await this.pool.query(
      `INSERT INTO ztp_logs (serial, mac, fabricante, modelo, cliente_nome, contrato_id, pppoe_login, vlan, wifi_ssid, status, detalhes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'SUCESSO', $10)`,
      [
        rawSerial,
        params.mac || null,
        params.fabricante || onuEncontrada.type || null,
        params.modelo || null,
        clienteNome,
        String(contratoId),
        login,
        vlan || null,
        wifiSsid,
        `Auto-provisionado com sucesso para ${clienteNome} (OLT: ${oltNome || 'N/A'}, CTO: ${cto || 'N/A'})`,
      ],
    ).catch((e) => this.logger.error(`[ZTP] Falha ao gravar log no banco: ${e.message}`));

    this.logger.log(`[ZTP] ✅ Sucesso! Provisionando ONT ${rawSerial} -> Login: ${login}, Contrato: ${contratoId}`);

    return {
      autorizado: true,
      serial: rawSerial,
      mac: params.mac,
      clienteNome,
      contratoId,
      pppoeLogin: login,
      pppoeSenha,
      vlan,
      wifiSsid,
      wifiSenha,
      oltNome,
      cto,
    };
  }

  /**
   * Registra tentativa de provisionamento negada (limite por IP) — sem senha.
   */
  async registrarTentativaNegada(serial: string, ip: string, motivo: string): Promise<void> {
    await this.db().catch(() => undefined);
    await this.pool
      .query(
        `INSERT INTO ztp_logs (serial, mac, status, detalhes) VALUES ($1, NULL, 'NEGADO', $2)`,
        [serial.slice(0, 64), `IP ${ip}: ${motivo}`],
      )
      .catch(() => undefined);
  }

  /** Expurgo de logs antigos (B8): mantém só os últimos `dias` (padrão 180). */
  async expurgarLogs(dias = 180): Promise<number> {
    await this.db();
    const rowCount = await viaFuncao(this.pool, 'citacs_expurgar_ztp', [dias], async () =>
      (await this.pool.query(`DELETE FROM ztp_logs WHERE criado_em < now() - make_interval(days => $1)`, [dias])).rowCount ?? 0,
    );
    this.logger.log(`Expurgo ztp_logs: ${rowCount} registro(s) com mais de ${dias} dias removidos.`);
    return rowCount ?? 0;
  }

  /**
   * Lista o histórico recente de ativações ZTP para o painel NOC.
   */
  async listarLogs(limite: number = 50): Promise<ZtpRegistroLog[]> {
    await this.db();
    const res = await this.pool.query(
      `SELECT id, serial, mac, fabricante, modelo, cliente_nome AS "clienteNome",
              contrato_id AS "contratoId", pppoe_login AS "pppoeLogin", vlan,
              wifi_ssid AS "wifiSsid", status, detalhes, criado_em AS "criadoEm"
       FROM ztp_logs
       ORDER BY criado_em DESC
       LIMIT $1`,
      [limite],
    );

    return res.rows.map((r) => ({
      id: r.id,
      serial: r.serial,
      mac: r.mac,
      fabricante: r.fabricante,
      modelo: r.modelo,
      clienteNome: r.clienteNome,
      contratoId: r.contratoId,
      pppoeLogin: r.pppoeLogin,
      vlan: r.vlan,
      wifiSsid: r.wifiSsid,
      status: r.status,
      detalhes: r.detalhes,
      criadoEm: r.criadoEm ? new Date(r.criadoEm).toISOString() : new Date().toISOString(),
    }));
  }
}
