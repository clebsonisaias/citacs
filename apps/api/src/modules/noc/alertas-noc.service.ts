import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { CpeService } from '../cpe/cpe.service';
import { decidirAvisos, IncidenteAvisado, textoAviso, textoNormalizado } from './alertas-noc';
import { chatIdWhatsapp, configWaha, enviarTextoWaha } from './whatsapp';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS noc_incidentes_avisados (
  chave text PRIMARY KEY,
  tipo text NOT NULL,
  clientes_avisados int NOT NULL,
  ultimo_visto timestamptz NOT NULL
);`;

/**
 * Avisa o grupo do NOC no WhatsApp (via WAHA) quando o Radar acha uma queda em massa:
 * novo incidente, mudança de tipo (ex.: energia virou rompimento), piora forte e
 * normalização. Liga com WAHA_URL + NOC_WHATSAPP_CHAT; intervalo em ALERTA_NOC_MIN
 * (padrão 5; 0 desliga). O que já foi avisado fica no Postgres, então um redeploy
 * não repete os avisos.
 */
@Injectable()
export class AlertasNocService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AlertasNocService.name);
  private readonly pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 2 }) : null;
  private pronto?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private rodando = false;
  /** Sem banco, o estado fica só na memória. */
  private memoria: IncidenteAvisado[] = [];

  constructor(private readonly cpe: CpeService) {}

  get destino() {
    return chatIdWhatsapp(process.env.NOC_WHATSAPP_CHAT || '');
  }

  get configurado() {
    return !!(configWaha() && this.destino);
  }

  onModuleInit() {
    const min = Number(process.env.ALERTA_NOC_MIN ?? 5);
    if (!this.configurado || !(min > 0)) return;
    this.timer = setInterval(() => void this.varrer(), min * 60_000);
    this.timer.unref();
    setTimeout(() => void this.varrer(), 90_000).unref();
    this.logger.log(`Alertas do NOC no WhatsApp ligados: varredura a cada ${min} min`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    void this.pool?.end().catch(() => undefined);
  }

  private db() {
    return (this.pronto ??= this.pool!.query(SCHEMA).then(
      () => undefined,
      (e) => {
        this.pronto = undefined;
        throw e;
      },
    ));
  }

  private async carregar(): Promise<IncidenteAvisado[]> {
    if (!this.pool) return this.memoria;
    await this.db();
    const { rows } = await this.pool.query(`SELECT chave, tipo, clientes_avisados, ultimo_visto FROM noc_incidentes_avisados`);
    return rows.map((r) => ({ chave: r.chave, tipo: r.tipo, clientesAvisados: r.clientes_avisados, ultimoVisto: new Date(r.ultimo_visto).getTime() }));
  }

  private async salvar(estado: IncidenteAvisado[]) {
    if (!this.pool) {
      this.memoria = estado;
      return;
    }
    const cli = await this.pool.connect();
    try {
      await cli.query('BEGIN');
      await cli.query('DELETE FROM noc_incidentes_avisados');
      for (const e of estado) {
        await cli.query(
          `INSERT INTO noc_incidentes_avisados (chave, tipo, clientes_avisados, ultimo_visto) VALUES ($1, $2, $3, $4)`,
          [e.chave, e.tipo, e.clientesAvisados, new Date(e.ultimoVisto).toISOString()],
        );
      }
      await cli.query('COMMIT');
    } catch (e) {
      await cli.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      cli.release();
    }
  }

  private get linkRadar() {
    return `${(process.env.ACS_URL_PUBLICA || 'https://acs.citmax.com.br').replace(/\/+$/, '')}/radar`;
  }

  private async enviar(texto: string) {
    const cfg = configWaha();
    const destino = this.destino;
    if (!cfg || !destino) throw new Error('WAHA_URL e NOC_WHATSAPP_CHAT não configurados');
    await enviarTextoWaha(cfg, destino, texto);
  }

  async varrer(): Promise<void> {
    if (this.rodando || !this.configurado) return;
    this.rodando = true;
    try {
      const atuais = await this.cpe.detectarIncidentesFibra();
      const antes = await this.carregar();
      const agora = Date.now();
      const d = decidirAvisos(antes, atuais, agora);

      // Só guarda como avisado o que foi enviado; se o WAHA falhar, tenta de novo na próxima volta.
      const falharam = new Set<string>();
      for (const a of d.avisar) {
        try {
          await this.enviar(textoAviso(a.inc, a.motivo, this.linkRadar, a.anterior));
        } catch (e) {
          falharam.add(a.chave);
          this.logger.warn(`Aviso do incidente ${a.chave} não foi enviado: ${(e as Error).message}`);
        }
      }
      const naoNormalizados: IncidenteAvisado[] = [];
      for (const n of d.normalizados) {
        try {
          await this.enviar(textoNormalizado(n, agora));
        } catch (e) {
          naoNormalizados.push(n);
          this.logger.warn(`Normalização do incidente ${n.chave} não foi enviada: ${(e as Error).message}`);
        }
      }

      const estado = d.estado
        .map((e) => {
          if (!falharam.has(e.chave)) return e;
          const ant = antes.find((x) => x.chave === e.chave);
          // Sem aviso entregue: volta ao estado anterior (ou some, se era novo).
          return ant ? { ...ant, ultimoVisto: e.ultimoVisto } : null;
        })
        .filter((e): e is IncidenteAvisado => !!e)
        .concat(naoNormalizados);
      await this.salvar(estado);
    } catch (e) {
      this.logger.warn(`Varredura de alertas do NOC falhou: ${(e as Error).message}`);
    } finally {
      this.rodando = false;
    }
  }

  /** Manda uma mensagem de teste para conferir a configuração. */
  async testar(): Promise<{ ok: true; destino: string }> {
    await this.enviar('✅ Teste do CITacs: os alertas de queda em massa do Radar vão chegar neste chat.');
    return { ok: true, destino: this.destino! };
  }
}
