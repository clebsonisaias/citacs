import { Body, Controller, Get, HttpException, HttpStatus, Post, Query, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ZtpService } from './ztp.service';
import { Admin, Publico } from '../auth/auth.guard';
import { IntegracaoGuard } from '../integracao/integracao.guard';
import { LimiteJanela } from '../integracao/integracao-util';
import { ipReal } from '../auth/auditoria-util';
import { ZtpProvisionInfo, ZtpRegistroLog } from '@citacs/shared';

@Controller('ztp')
export class ZtpController {
  constructor(private readonly ztpService: ZtpService) {}

  // Limite por IP no provisionamento (C1): 30 consultas/min por endereço.
  // O IntegracaoGuard já limita por sistema (60/min); este freia varredura de seriais.
  private readonly limiteIp = new LimiteJanela(Number(process.env.ZTP_LIMITE_IP_MIN) || 30, 60_000);

  /**
   * Endpoint de consulta chamado pelo GenieACS Extension durante o evento 0 BOOTSTRAP.
   * NÃO é rota aberta: exige a chave de integração dedicada do GenieACS
   * (Authorization: Bearer <chave>, sistema `genieacs`).
   * O @Publico() só desliga o guard de sessão (o GenieACS não tem cookie);
   * quem autentica aqui é o IntegracaoGuard. Sem chave válida: 401.
   */
  @Publico()
  @UseGuards(IntegracaoGuard)
  @Get('provision-info')
  async obterInfoProvisao(
    @Query('serial') serial?: string,
    @Query('mac') mac?: string,
    @Query('manufacturer') manufacturer?: string,
    @Query('model') model?: string,
    @Req() req?: any,
  ): Promise<ZtpProvisionInfo> {
    const ip = ipReal(req?.headers?.['x-forwarded-for'], req?.socket?.remoteAddress);
    // F1 (revisão do PR #20): só a chave do sistema `genieacs` destrava este endpoint.
    // O guard valida qualquer chave de integração; sem esta checagem, a chave do
    // AtendeHub (ou outra futura) também devolveria as credenciais PPPoE/Wi-Fi.
    if (req?.sistemaIntegracao !== 'genieacs') {
      await this.ztpService.registrarTentativaNegada(serial || '', ip || '', 'sistema de integração não autorizado para provision-info');
      throw new UnauthorizedException('Sistema de integração não autorizado para provisionamento');
    }
    if (ip && !this.limiteIp.permitir(ip)) {
      await this.ztpService.registrarTentativaNegada(serial || '', ip, 'limite por IP excedido (30/min)');
      throw new HttpException('Muitas consultas de provisionamento; tente em instantes', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!serial && !mac) {
      return {
        autorizado: false,
        motivo: 'Parâmetro serial ou mac é obrigatório para provisionamento',
      };
    }

    return this.ztpService.resolverProvisao({
      serial: serial || '',
      mac,
      fabricante: manufacturer,
      modelo: model,
    });
  }

  /**
   * Histórico de ativações Zero-Touch para o painel NOC.
   */
  @Get('logs')
  async listarLogs(@Query('limite') limite?: string): Promise<ZtpRegistroLog[]> {
    const lim = limite ? Math.min(Math.max(parseInt(limite, 10) || 50, 1), 200) : 50;
    return this.ztpService.listarLogs(lim);
  }

  /** Expurgo de logs antigos (B8): só admin. */
  @Admin()
  @Post('logs/expurgo')
  async expurgarLogs(@Body() body: { dias?: number }) {
    const dias = body?.dias && Number.isFinite(body.dias) ? Math.min(Math.max(Math.trunc(body.dias), 30), 3650) : 180;
    const removidos = await this.ztpService.expurgarLogs(dias);
    return { removidos, dias };
  }
}
