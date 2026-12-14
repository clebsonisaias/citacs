import { Module } from '@nestjs/common';
import { GenieacsModule } from '../genieacs/genieacs.module';
import { HistoricoQuedasService } from './historico-quedas.service';
import { ClienteController, SgpService } from './sgp.service';
import { VarreduraQuedasService } from './varredura-quedas.service';

@Module({
  imports: [GenieacsModule],
  controllers: [ClienteController],
  providers: [SgpService, HistoricoQuedasService, VarreduraQuedasService],
  exports: [SgpService, HistoricoQuedasService],
})
export class SgpModule {}
