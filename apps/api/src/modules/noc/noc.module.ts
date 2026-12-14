import { Module } from '@nestjs/common';
import { CpeModule } from '../cpe/cpe.module';
import { AlertasNocService } from './alertas-noc.service';
import { NocController } from './noc.controller';

@Module({
  imports: [CpeModule],
  controllers: [NocController],
  providers: [AlertasNocService],
})
export class NocModule {}
