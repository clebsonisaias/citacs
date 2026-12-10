import { Module } from '@nestjs/common';
import { ZtpController } from './ztp.controller';
import { ZtpService } from './ztp.service';
import { SgpModule } from '../sgp/sgp.module';
import { GenieacsModule } from '../genieacs/genieacs.module';
import { IntegracaoModule } from '../integracao/integracao.module';

@Module({
  // IntegracaoModule exporta o IntegracaoGuard (C1): a chave do GenieACS é validada por ele.
  imports: [SgpModule, GenieacsModule, IntegracaoModule],
  controllers: [ZtpController],
  providers: [ZtpService],
  exports: [ZtpService],
})
export class ZtpModule {}
