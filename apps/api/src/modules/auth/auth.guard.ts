import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from './auth.service';
import { COOKIE, lerCookie, opcoesCookie, podeEscrever } from './auth-util';

/** Rota aberta sem login (só o login e o logout). */
export const Publico = () => SetMetadata('publico', true);
/** Altera roteador: perfil escrita ou admin. */
export const Escrita = () => SetMetadata('escrita', true);
/** Gestão da equipe: só admin. */
export const Admin = () => SetMetadata('admin', true);
/** Liberada para quem ainda está com a senha temporária (ver quem sou, trocar a senha). */
export const SenhaTemporariaOk = () => SetMetadata('senhaTemporariaOk', true);

/** Guard global: toda rota exige sessão, a não ser as marcadas com @Publico(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const marca = (chave: string) => this.reflector.getAllAndOverride<boolean>(chave, [ctx.getHandler(), ctx.getClass()]);
    if (marca('publico')) return true;

    const req = ctx.switchToHttp().getRequest();
    const token = lerCookie(req.headers.cookie, COOKIE);
    const sessao = await this.auth.validar(token);
    if (!sessao) throw new UnauthorizedException('Faça login');
    const { usuario, novo } = sessao;
    if (novo) {
      // Rotação: o navegador passa a usar o token novo; o antigo morre em 60 s.
      ctx.switchToHttp().getResponse().cookie(COOKIE, novo.token, opcoesCookie(novo.expiraEm.getTime() - Date.now()));
    }
    if (usuario.trocarSenha && !marca('senhaTemporariaOk')) throw new ForbiddenException('Troque a senha temporária antes de continuar');
    if (marca('admin') && usuario.perfil !== 'admin') throw new ForbiddenException('Só o administrador pode fazer isso');
    if (marca('escrita') && !podeEscrever(usuario.perfil)) throw new ForbiddenException('Seu perfil é só de leitura');

    req.usuario = usuario;
    // Sempre o token em uso a partir de agora (o novo, se girou): "encerrar outras" não derruba a própria sessão.
    req.tokenSessao = novo?.token ?? token;
    return true;
  }
}
