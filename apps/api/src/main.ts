import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Logger, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);

  // CORS restrito (M1): só a origem do web, nunca '*', porque credenciais
  // (cookie de sessão) não podem andar junto com origem aberta.
  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? 'https://acs.citmax.com.br',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  app.setGlobalPrefix('api');
  // No rolling update o Coolify manda SIGTERM ao container antigo: fecha o
  // servidor terminando as requisições em andamento, sem cortar ninguém.
  app.enableShutdownHooks();
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));

  // Documentação Swagger (A3): só fora de produção. Em produção a rota
  // /api/docs ficaria pública via proxy, expondo rotas, DTOs e esquemas.
  const port = process.env.PORT || 4000;
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('CITacs API')
      .setDescription('Backend para Gerenciamento TR-069 GenieACS com Inteligência Artificial')
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
    logger.log(`📚 Swagger Docs disponível em: http://localhost:${port}/docs`);
  }

  await app.listen(port);
  logger.log(`🚀 CITacs API rodando na porta: ${port}`);
}

bootstrap();
