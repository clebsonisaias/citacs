import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { mapComLimite } from './causa-queda';
import { HistoricoQuedasService } from './historico-quedas.service';
import { SgpService } from './sgp.service';

/** ONU caída na lista do SGP: sem sinal, 0 dBm ou -40 dBm (o mesmo critério do Radar de incidentes). */
export function onuCaida(o: any): boolean {
  const rx = o?.info_rx ? parseFloat(o.info_rx) : null;
  return rx === null || rx <= -38 || rx === 0;
}

/**
 * De tempos em tempos olha a lista de ONUs do SGP e anota no histórico cada ONU que
 * acabou de cair, com a causa lida da OLT. Intervalo em QUEDAS_VARREDURA_MIN (padrão 5;
 * 0 desliga). Quedas mais curtas que o intervalo podem passar sem ser vistas.
 */
@Injectable()
export class VarreduraQuedasService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VarreduraQuedasService.name);
  private timer?: NodeJS.Timeout;
  private rodando = false;
  /** ONUs caídas na última varredura (null antes da primeira). */
  private caidasAntes: Set<string> | null = null;

  constructor(
    private readonly sgp: SgpService,
    private readonly historico: HistoricoQuedasService,
  ) {}

  onModuleInit() {
    const min = Number(process.env.QUEDAS_VARREDURA_MIN ?? 5);
    if (!this.sgp.configurado || !this.historico.ativo || !(min > 0)) return;
    // Primeira volta 1 min depois de subir, para não pesar na partida.
    this.timer = setInterval(() => void this.varrer(), min * 60_000);
    setTimeout(() => void this.varrer(), 60_000).unref();
    this.timer.unref();
    this.logger.log(`Histórico de quedas ligado: varredura a cada ${min} min`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async varrer(): Promise<void> {
    if (this.rodando) return;
    this.rodando = true;
    try {
      const onus = await this.sgp.listarOnusComTelemetria();
      if (!onus.length) return;
      const caidas = onus.filter((o: any) => o?.id != null && onuCaida(o));
      const agora = new Set(caidas.map((o: any) => String(o.id)));
      const primeira = this.caidasAntes == null;
      // Na primeira volta não dá para saber quem acabou de cair: só anota quem tem a hora da OLT.
      const novas = caidas.filter((o: any) => primeira || !this.caidasAntes!.has(String(o.id)));
      this.caidasAntes = agora;

      // Teto e 5 consultas por vez, para uma queda grande não derrubar o SGP/OLT.
      await mapComLimite(novas.slice(0, 300), 5, async (o: any) => {
        const c = await this.sgp.causaQuedaOnu(o.id);
        if (primeira && !c.ultimaQuedaEm) return;
        await this.historico.registrar({
          onuId: o.id,
          quandoOlt: c.ultimaQuedaEm,
          causa: c.causa,
          motivo: c.motivoBruto,
          olt: o.olt_name,
          slot: o.slot,
          pon: o.pon,
          cto: o.cto,
          login: o.service_login || o.login,
          cliente: o.service_cliente,
        });
      });
      await this.historico.limparAntigas();
    } catch (e) {
      this.logger.warn(`Varredura de quedas falhou: ${(e as Error).message}`);
    } finally {
      this.rodando = false;
    }
  }
}
