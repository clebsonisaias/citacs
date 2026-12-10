import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { CpeService } from './cpe.service';
import { IsIn, IsInt, IsOptional, IsString, IsUrl, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { Admin, Escrita } from '../auth/auth.guard';
import { Auditar } from '../auth/auditoria.service';

const BANDAS = ['2.4GHz', '5GHz'] as const;
// Canais válidos de 2,4 GHz (1–13) e 5 GHz (UNII), mais "auto".
const CANAIS = [...Array.from({ length: 13 }, (_, i) => i + 1), 36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165, 169, 173, 177, 'auto'];

/** Corpos validados no servidor: a tela não é a única porta de entrada da API. */
class WifiDto {
  @IsIn(BANDAS) band: '2.4GHz' | '5GHz';
  @IsOptional() @IsString() @Length(1, 32) ssid?: string;
  @IsOptional() @IsString() @Length(8, 63, { message: 'A senha do Wi-Fi deve ter de 8 a 63 caracteres' })
  @Matches(/^[\x20-\x7E]+$/, { message: 'A senha do Wi-Fi só pode ter letras, números e símbolos comuns (sem acento)' })
  password?: string;
  @IsOptional() @IsIn(CANAIS, { message: 'Canal inválido' }) channel?: number | 'auto';
}

class BandaDto {
  @IsIn(BANDAS) band: '2.4GHz' | '5GHz';
}

class PingDto {
  // IPv4 ou nome de host; nada de espaço, barra ou parâmetro.
  @IsOptional() @IsString() @MaxLength(253) @Matches(/^[A-Za-z0-9.-]+$/, { message: 'Host inválido' }) host?: string;
  @IsOptional() @IsInt() @Min(1) @Max(20) count?: number;
}

class SpeedtestDto {
  @IsOptional() @IsUrl({ protocols: ['http', 'https'], require_protocol: true, require_tld: false }, { message: 'Endereço de teste inválido' }) @MaxLength(300)
  downloadUrl?: string;
}

@Controller('cpes')
export class CpeController {
  constructor(private readonly cpeService: CpeService) {}

  @Get()
  async findAll(@Query('search') search?: string) {
    return this.cpeService.listCpes(search);
  }

  @Admin()
  @Auditar('excluir cpe', { freio: true })
  @Delete(':id')
  async deleteCpe(@Param('id') id: string) {
    return this.cpeService.deleteCpe(id);
  }

  @Get('radar/alertas')
  async obterRadarAlertas() {
    return this.cpeService.obterRadarPreditivo();
  }

  @Get('radar/incidentes')
  async obterIncidentesFibra() {
    return this.cpeService.detectarIncidentesFibra();
  }

  @Get('radar/fantasmas')
  async obterComodatosFantasma() {
    return this.cpeService.auditarComodatosFantasma();
  }

  @Get(':id/diagnostics/linha')
  async obterDiagnosticoLinha(@Param('id') id: string) {
    return this.cpeService.obterDiagnosticoLinhaTr143(id);
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.cpeService.getCpeById(id);
  }

  @Get(':id/parameters')
  async getParameters(@Param('id') id: string) {
    return this.cpeService.getParameters(id);
  }

  @Escrita()
  @Auditar('reiniciar', { freio: true })
  @Post(':id/reboot')
  async reboot(@Param('id') id: string) {
    return this.cpeService.reboot(id);
  }

  // Reset de fábrica apaga a configuração do cliente: só admin, e passa pelo freio.
  @Admin()
  @Auditar('reset de fábrica', { freio: true })
  @Post(':id/factory-reset')
  async factoryReset(@Param('id') id: string) {
    return this.cpeService.factoryReset(id);
  }

  @Escrita()
  @Auditar('wifi', { freio: true })
  @Post(':id/wifi')
  async configureWifi(@Param('id') id: string, @Body() body: WifiDto) {
    // O serviço prefixa "NetGo_": o nome final precisa caber nos 32 bytes do SSID.
    if (body.ssid && Buffer.byteLength(`NetGo_${body.ssid.replace(/^NetGo_/i, '').trim()}`) > 32) {
      throw new BadRequestException('O nome da rede Wi-Fi está longo demais');
    }
    return this.cpeService.configureWifi(id, body.band, { ssid: body.ssid, password: body.password, channel: body.channel });
  }

  @Escrita()
  @Auditar('wifi-otimizar', { freio: true })
  @Post(':id/wifi/otimizar')
  async otimizarWifi(@Param('id') id: string, @Body() body: BandaDto) {
    return this.cpeService.otimizarCanalWifi(id, body.band);
  }

  @Escrita()
  @Auditar('refresh', { freio: true })
  @Post(':id/refresh')
  async refresh(@Param('id') id: string) {
    return this.cpeService.refresh(id);
  }

  @Get(':id/diagnostics/ping')
  async getPingDiagnostics(@Param('id') id: string) {
    return this.cpeService.getPingDiagnostics(id);
  }

  @Escrita()
  @Auditar('ping', { freio: true })
  @Post(':id/diagnostics/ping')
  async triggerPingDiagnostics(@Param('id') id: string, @Body() body: PingDto) {
    return this.cpeService.triggerPingDiagnostics(id, body?.host || '8.8.8.8', body?.count || 4);
  }

  @Escrita()
  @Auditar('speedtest', { freio: true })
  @Post(':id/diagnostics/speedtest')
  async triggerSpeedtest(@Param('id') id: string, @Body() body: SpeedtestDto) {
    return this.cpeService.triggerSpeedtest(id, body?.downloadUrl);
  }
}
