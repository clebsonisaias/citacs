import { Module } from '@nestjs/common';
import { GenieacsModule } from '../genieacs/genieacs.module';
import { AuthModule } from '../auth/auth.module';
import { CpeModule } from '../cpe/cpe.module';
import { IntegracaoController } from './integracao.controller';
import { IntegracaoGuard } from './integracao.guard';
import { ChavesIntegracaoController } from './chaves.controller';
import { ChavesIntegracaoService } from './chaves.service';

@Module({
  // CpeModule: o controller usa o CpeService (Wi-Fi/reiniciar); sem ele a API não sobe.
  imports: [GenieacsModule, AuthModule, CpeModule],
  controllers: [IntegracaoController, ChavesIntegracaoController],
  providers: [IntegracaoGuard, ChavesIntegracaoService],
  // O ZTP reutiliza o guard para a chave dedicada do GenieACS (C1).
  exports: [IntegracaoGuard, ChavesIntegracaoService],
})
export class IntegracaoModule {}
