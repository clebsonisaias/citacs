import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { Admin } from '../auth/auth.guard';
import { AuditoriaService } from '../auth/auditoria.service';
import { ipReal } from '../auth/auditoria-util';
import { LgpdService } from './lgpd.service';
import { loginTitular, resumoLogin } from './lgpd-util';

/**
 * Pedidos de titulares clientes (LGPD, art. 18). Só administrador.
 * O registro em auditoria guarda um resumo (sha256) do login, não o login,
 * para a exclusão não deixar o próprio dado de volta na trilha.
 */
@Admin()
@Controller('lgpd')
export class LgpdController {
  constructor(
    private readonly lgpd: LgpdService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private registrar(req: any, acao: string, login: string, extra: object = {}) {
    const ip = ipReal(req.headers['x-forwarded-for'], req.socket?.remoteAddress);
    void this.auditoria.registrar(req.usuario, acao, null, 'ok', { titular: resumoLogin(login), ...extra }, ip);
  }

  /** GET /api/lgpd/assinante?login=<pppoe> — o que o CITacs guarda desse cliente. */
  @Get('assinante')
  async consultar(@Query('login') bruto: unknown, @Req() req: any) {
    const login = loginTitular(bruto);
    if (!login) throw new BadRequestException('Informe o login PPPoE completo do titular');
    const r = await this.lgpd.consultarAssinante(login);
    this.registrar(req, 'lgpd consulta do titular', login, { ztp: r.ztp.length, auditoria: r.auditoria.length });
    return r;
  }

  /** POST /api/lgpd/assinante/excluir { login } — anonimiza os registros desse cliente no CITacs. */
  @Post('assinante/excluir')
  @HttpCode(200)
  async excluir(@Body() body: { login?: unknown }, @Req() req: any) {
    const login = loginTitular(body?.login);
    if (!login) throw new BadRequestException('Informe o login PPPoE completo do titular');
    const r = await this.lgpd.anonimizarAssinante(login);
    this.registrar(req, 'lgpd exclusão do titular', login, r);
    return {
      ...r,
      aviso: 'Registros do CITacs anonimizados. Faça também a exclusão no SGP e no GenieACS, se o pedido abranger esses sistemas.',
    };
  }

  /** POST /api/lgpd/retencao — roda o expurgo de retenção agora (o automático roda 1x por dia). */
  @Post('retencao')
  @HttpCode(200)
  async retencao(@Req() req: any) {
    const r = await this.lgpd.expurgarRetencao();
    const ip = ipReal(req.headers['x-forwarded-for'], req.socket?.remoteAddress);
    void this.auditoria.registrar(req.usuario, 'expurgo de retenção', null, 'ok', r, ip);
    return r;
  }
}
