import { Controller, Get, Post, ServiceUnavailableException } from '@nestjs/common';
import { Admin } from '../auth/auth.guard';
import { Auditar } from '../auth/auditoria.service';
import { AlertasNocService } from './alertas-noc.service';

@Admin()
@Controller('noc/alertas')
export class NocController {
  constructor(private readonly alertas: AlertasNocService) {}

  /** Se os alertas no WhatsApp estão ligados (sem expor a chave do WAHA). */
  @Get()
  status() {
    return { configurado: this.alertas.configurado, destino: this.alertas.destino };
  }

  @Auditar('teste de alerta do NOC no WhatsApp')
  @Post('teste')
  async teste() {
    if (!this.alertas.configurado) throw new ServiceUnavailableException('Configure WAHA_URL e NOC_WHATSAPP_CHAT na API');
    try {
      return await this.alertas.testar();
    } catch (e) {
      throw new ServiceUnavailableException((e as Error).message);
    }
  }
}
