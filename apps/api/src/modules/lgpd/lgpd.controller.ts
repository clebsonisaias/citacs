import { BadRequestException, Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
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

  /** POST /api/lgpd/assinante { login } — o que o CITacs guarda desse cliente (POST para o login não ir para log de proxy). */
  @Post('assinante')
  @HttpCode(200)
  async consultar(@Body() body: { login?: unknown }, @Req() req: any) {
    const login = loginTitular(body?.login);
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
      aviso: r.encontrado
        ? 'Registros do CITacs anonimizados. Faça também a exclusão no SGP e no GenieACS, se o pedido abranger esses sistemas.'
        : 'Nada foi encontrado com esse login no CITacs. Confira o login; o SGP e o GenieACS ainda precisam ser verificados.',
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
