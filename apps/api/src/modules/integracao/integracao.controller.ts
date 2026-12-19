import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { Publico } from '../auth/auth.guard';
import { AuditoriaService } from '../auth/auditoria.service';
import { ipReal } from '../auth/auditoria-util';
import { GenieacsService } from '../genieacs/genieacs.service';
import { CpeService } from '../cpe/cpe.service';
import { diagnosticar } from '../genieacs/diagnostico';
import { IntegracaoGuard } from './integracao.guard';
import { confere, consultaNbi, escolherUnico, INTEGRACAO_ESCRITA_MAX, lerBusca, nomeAtendente, projetar, sistemaPodeEscrever } from './integracao-util';

/** Corpo validado no servidor (o ValidationPipe global recusa o que fugir disto e descarta campo extra). */
class AlterarWifiIntegracaoDto {
  // O login vem cru do SGP: espaço nas pontas é tirado antes de validar.
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @Length(1, 64) @Matches(/^[A-Za-z0-9._@-]+$/, { message: 'PPPoE inválido' }) pppoe: string;
  @IsOptional() @IsString() @MaxLength(32) ssid?: string;
  // WPA2/WPA3: 8 a 63 caracteres imprimíveis.
  @IsOptional() @IsString() @Length(8, 63, { message: 'A senha do Wi-Fi deve ter de 8 a 63 caracteres' })
  @Matches(/^[\x20-\x7E]+$/, { message: 'A senha do Wi-Fi só pode ter letras, números e símbolos comuns (sem acento)' })
  senha?: string;
  @IsOptional() @IsIn(['2.4GHz', '5GHz', 'ambas']) banda?: '2.4GHz' | '5GHz' | 'ambas';
}

class ReiniciarIntegracaoDto {
  // O login vem cru do SGP: espaço nas pontas é tirado antes de validar.
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @Length(1, 64) @Matches(/^[A-Za-z0-9._@-]+$/, { message: 'PPPoE inválido' }) pppoe: string;
}

/**
 * API de integração com sistemas parceiros (CITchat / AtendeHub).
 * Autenticação via chave Bearer configurada em INTEGRACAO_CHAVES ou no banco.
 */
@Publico()
@UseGuards(IntegracaoGuard)
@Controller('integracao/v1')
export class IntegracaoController {
  constructor(
    private readonly genie: GenieacsService,
    private readonly cpeService: CpeService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** GET /api/integracao/v1/cpe?pppoe=<login> | ?sn=<serial> | ?ip=<ipv4> */
  @Get('cpe')
  async cpe(@Query() q: Record<string, unknown>, @Req() req: any) {
    const busca = lerBusca(q);
    if ('erro' in busca) throw new BadRequestException(busca.erro);

    const quem = { login: `integracao:${req.sistemaIntegracao}` };
    const ip = ipReal(req.headers['x-forwarded-for'], req.socket?.remoteAddress);
    const detalhe = { busca: busca.tipo, atendente: nomeAtendente(req.headers['x-atendente']) };
    const registrar = (alvo: string | null, resultado: 'ok' | 'erro', extra?: object) =>
      void this.auditoria.registrar(quem, 'consulta integração', alvo, resultado, { ...detalhe, ...extra }, ip);

    let ids: string[];
    try {
      ids = await this.genie.buscarIds(consultaNbi(busca));
    } catch {
      registrar(null, 'erro', { motivo: 'acs indisponivel' });
      throw new ServiceUnavailableException('ACS indisponível');
    }

    // A consulta traz candidatos; só vale quem bate de verdade depois de normalizado.
    const achados = [];
    for (const id of ids) {
      const r = await this.genie.getDeviceComParams(id);
      if (r && confere(busca, r.cpe, id.split('-').at(-1))) achados.push(r);
    }
    const escolha = escolherUnico(achados);
    if ('erro' in escolha && escolha.erro === 'nenhum') {
      registrar(null, 'ok', { encontrado: false });
      throw new NotFoundException('Nenhum roteador no ACS para este cliente');
    }
    if ('erro' in escolha) {
      // IP com CGNAT ou login repetido: devolver o primeiro mostraria o roteador de outra pessoa.
      registrar(null, 'erro', { motivo: 'ambiguo', candidatos: achados.length });
      throw new ConflictException('Mais de um roteador casa com a busca; use o serial');
    }

    const { cpe, params } = escolha.unico;
    let diag = null;
    try {
      diag = diagnosticar(params, { online: cpe.online, ultimoInform: cpe.lastInform });
    } catch {
      diag = null; // diagnóstico é extra: sem ele, os dados do roteador ainda servem
    }
    registrar(cpe.id, 'ok', { encontrado: true });
    return projetar(cpe, diag);
  }

  /**
   * POST /api/integracao/v1/cpe/wifi
   * Altera nome e senha do Wi-Fi pelo CITchat/WhatsApp.
   * Regra estrita institucional: O nome sempre inicia com NetGo_ (ex: NetGo_Jose).
   */
  @Post('cpe/wifi')
  async alterarWifi(@Body() body: AlterarWifiIntegracaoDto, @Req() req: any) {
    const login = body.pppoe.trim().toLowerCase();

    let ssidFormatado: string | undefined = undefined;
    if (body.ssid) {
      const limpo = body.ssid.replace(/^NetGo_/i, '').trim();
      if (!limpo) throw new BadRequestException('O nome da rede Wi-Fi não pode ser vazio');
      ssidFormatado = `NetGo_${limpo}`;
    }
    if (!ssidFormatado && !body.senha) throw new BadRequestException('Informe o nome ou a senha do Wi-Fi');

    const banda = body.banda || 'ambas';
    const ssid5 = ssidFormatado
      ? (ssidFormatado.endsWith(' 5G') || ssidFormatado.endsWith('_5G') ? ssidFormatado : `${ssidFormatado} 5G`)
      : undefined;
    // SSID tem no máximo 32 bytes: confere o nome final de cada banda que vai mudar.
    const finais = [banda !== '5GHz' ? ssidFormatado : undefined, banda !== '2.4GHz' ? ssid5 : undefined];
    if (finais.some((n) => n && Buffer.byteLength(n) > 32)) throw new BadRequestException('O nome da rede Wi-Fi está longo demais');
    return this.escritaIntegracao(req, 'alterar wifi integração', login, { ssid: ssidFormatado, banda }, async (cpe) => {
      const resultados: Record<string, any> = {};
      if (banda === '2.4GHz' || banda === 'ambas') {
        resultados['2.4GHz'] = await this.cpeService.configureWifi(cpe.id, '2.4GHz', {
          ssid: ssidFormatado,
          password: body.senha,
        });
      }
      if (banda === '5GHz' || banda === 'ambas') {
        resultados['5GHz'] = await this.cpeService.configureWifi(cpe.id, '5GHz', {
          ssid: ssid5,
          password: body.senha,
        });
      }
      return {
        sucesso: true,
        mensagem: `Wi-Fi atualizado com sucesso! Nome da rede: ${ssidFormatado || 'mantido'}`,
        ssid: ssidFormatado,
        banda,
      };
    });
  }

  /**
   * POST /api/integracao/v1/cpe/reiniciar
   * Reinicia o roteador remotamente pelo CITchat/WhatsApp.
   */
  @Post('cpe/reiniciar')
  async reiniciar(@Body() body: ReiniciarIntegracaoDto, @Req() req: any) {
    const login = body.pppoe.trim().toLowerCase();
    return this.escritaIntegracao(req, 'reiniciar roteador integração', login, {}, async (cpe) => {
      await this.cpeService.reboot(cpe.id);
      return {
        sucesso: true,
        mensagem: 'Comando de reinicialização enviado ao roteador com sucesso.',
        cpeId: cpe.id,
      };
    });
  }

  /**
   * Toda alteração de roteador vinda de integração passa por aqui, conferida no
   * servidor: o sistema da chave precisa ter permissão de escrita, o login tem de
   * apontar para UM roteador só, e o freio vale (por sistema e por roteador).
   * Tudo fica na auditoria, inclusive recusa e erro (nunca a senha do Wi-Fi).
   */
  private async escritaIntegracao<T>(
    req: any,
    acao: string,
    login: string,
    extra: Record<string, unknown>,
    executar: (cpe: { id: string }) => Promise<T>,
  ): Promise<T> {
    const quem = { login: `integracao:${req.sistemaIntegracao}` };
    const ip = ipReal(req.headers['x-forwarded-for'], req.socket?.remoteAddress);
    const detalhe = { login, ...extra, atendente: nomeAtendente(req.headers['x-atendente']) };

    if (!sistemaPodeEscrever(req.sistemaIntegracao, process.env.INTEGRACAO_SISTEMAS_ESCRITA)) {
      void this.auditoria.registrar(quem, acao, null, 'bloqueado', { ...detalhe, motivo: 'chave sem permissão de escrita' }, ip);
      throw new ForbiddenException('Esta chave de integração não pode alterar roteadores');
    }

    const cpe = await this.obterCpePorLogin(login);

    const reserva = await this.auditoria.reservarIntegracao(quem, acao, cpe.id, detalhe, ip, INTEGRACAO_ESCRITA_MAX);
    if ('motivo' in reserva) throw new HttpException(reserva.motivo, HttpStatus.TOO_MANY_REQUESTS);

    try {
      const r = await executar(cpe);
      await this.auditoria.concluirReserva(reserva.id, 'ok', detalhe);
      return r;
    } catch (e) {
      await this.auditoria.concluirReserva(reserva.id, 'erro', { ...detalhe, erro: (e as Error).message });
      throw e;
    }
  }

  private async obterCpePorLogin(login: string) {
    const busca = { tipo: 'pppoe' as const, valor: login };
    let ids: string[];
    try {
      ids = await this.genie.buscarIds(consultaNbi(busca));
    } catch {
      throw new ServiceUnavailableException('ACS indisponível');
    }

    const achados = [];
    for (const id of ids) {
      const r = await this.genie.getDeviceComParams(id);
      if (r && confere(busca, r.cpe, id.split('-').at(-1))) achados.push(r.cpe);
    }
    // Login repetido em dois roteadores: alterar o primeiro poderia mexer no de outra pessoa.
    const escolha = escolherUnico(achados);
    if ('erro' in escolha && escolha.erro === 'ambiguo')
      throw new ConflictException('Mais de um roteador com este login no ACS; altere pelo painel do CITacs');
    if ('unico' in escolha) return escolha.unico;

    throw new NotFoundException(`Roteador do cliente ${login} não localizado no ACS`);
  }
}
