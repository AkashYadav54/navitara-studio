import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { JwtModule } from '@nestjs/jwt';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import { config } from './config';
import * as entities from './entities';
import { AuthGuard } from './common/auth.guard';
import { AllExceptionsFilter } from './common/error.filter';
import { UsageService } from './common/usage.service';
import { AuthController, AuthService } from './auth/auth.module';
import { CredentialsService } from './providers/credentials.service';
import { GeminiProvider, GroqProvider, LlmService } from './providers/llm.providers';
import { StockService } from './providers/stock.service';
import { TtsService } from './providers/tts.service';
import { WorkerClient } from './render/worker.client';
import { ClearanceService } from './pipeline/clearance.service';
import { FilesController, IntegrationsController, MediaController, ProjectsController, VoiceController, WorkspaceController } from './pipeline/controllers';
import { PipelineProcessor, QUEUE } from './pipeline/pipeline.processor';
import { ProgressGateway } from './pipeline/progress.gateway';
import { YoutubePublishingController, YoutubePublishingService } from './youtube/publishing';
import { YoutubeController, YoutubeService } from './youtube/youtube';
import { AutomationSchedule, SCHEDULE_QUEUE, ScheduleProcessor } from './pipeline/automation-schedule';
import { WorkflowRuns } from './pipeline/workflow-runs';
import { ThumbnailDesignsController } from './pipeline/thumbnail-designs.controller';
import { AutomationController } from './pipeline/automation.controller';
import { PipelineCoordinator } from './pipeline/pipeline-coordinator';
import { ScriptService } from './pipeline/script.service';

const entityList = Object.values(entities).filter((e) => typeof e === 'function') as Function[];

@Module({
  imports: [
    TypeOrmModule.forRoot({ type: 'postgres', url: config.databaseUrl, entities: entityList, namingStrategy: new SnakeNamingStrategy(), synchronize: false, migrationsRun: false }),
    TypeOrmModule.forFeature(entityList),
    BullModule.forRoot({ connection: config.redis }),
    BullModule.registerQueue({ name: QUEUE }, { name: SCHEDULE_QUEUE }),
    JwtModule.register({}),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
  ],
  controllers: [AuthController, ProjectsController, FilesController, VoiceController, MediaController, IntegrationsController, WorkspaceController, YoutubeController, YoutubePublishingController, AutomationController, ThumbnailDesignsController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard }, { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_FILTER, useClass: AllExceptionsFilter },
    AuthService, UsageService, CredentialsService, GeminiProvider, GroqProvider, LlmService, TtsService, StockService, WorkerClient,
    ScriptService, ClearanceService, ProgressGateway, PipelineProcessor, YoutubeService, YoutubePublishingService, PipelineCoordinator, WorkflowRuns, AutomationSchedule, ScheduleProcessor,
  ],
})
export class AppModule {}
