import { Controller, Post, Body, Param, Get, Req, HttpException, HttpStatus } from '@nestjs/common';
import { AiService } from './ai.service';
import { GenieacsService } from '../genieacs/genieacs.service';
import { SgpService } from '../sgp/sgp.service';
import { AiChatMessage } from '@citacs/shared';
import { LimiteJanela } from '../integracao/integracao-util';

@Controller('ai')
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly genieacsService: GenieacsService,
    private readonly sgp: SgpService
  ) {}

  // Limite do chat por usuário (M6): sem ele, qualquer conta dispara chamadas à OpenAI sem teto.
  private readonly limiteChat = new LimiteJanela(Number(process.env.AI_CHAT_LIMITE_HORA) || 30, 60 * 60_000);

  @Post('diagnose/:cpeId')
  async diagnose(
    @Param('cpeId') cpeId: string,
    @Body('tenantId') tenantId?: string
  ) {
    const found = await this.genieacsService.getDeviceComParams(cpeId);
    if (!found) {
      return {
        error: 'Dispositivo não encontrado no ACS',
      };
    }
    // Com o plano do SGP, o diagnóstico compara a velocidade negociada com a contratada.
    const planoMbps = await this.sgp.planoMbpsDoCpe(found.cpe);
    return this.aiService.diagnoseCpe(found.cpe, found.params, tenantId, planoMbps);
  }

  @Post('chat')
  async chat(
    @Body()
    body: {
      messages: AiChatMessage[];
      cpeId?: string;
      tenantId?: string;
    },
    @Req() req: any,
  ) {
    // M6: 30 mensagens por hora por usuário (AI_CHAT_LIMITE_HORA). Sem limite, o custo OpenAI é aberto.
    const usuarioId = req.usuario?.id ?? 'anonimo';
    if (!this.limiteChat.permitir(`chat:${usuarioId}`)) {
      throw new HttpException('Limite de mensagens da IA por hora atingido. Tente de novo mais tarde.', HttpStatus.TOO_MANY_REQUESTS);
    }
    // Só o id: os dados do roteador a IA busca pelas ferramentas, sem IP, MAC nem login.
    return this.aiService.chatWithCopilot(
      Array.isArray(body.messages) ? body.messages : [],
      typeof body.cpeId === 'string' ? body.cpeId : undefined,
      body.tenantId
    );
  }
}
