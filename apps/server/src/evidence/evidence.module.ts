import { Module, type DynamicModule } from '@nestjs/common';
import type { Config } from '../platform/config.js';
import { ContentsService } from './contents.service.js';
import { EvidenceWorker } from './evidence.worker.js';
import {
  AgentRecordsController,
  RecordsController,
  ReviewerKeysController,
  WitnessController,
} from './record.controllers.js';
import { RecordsService } from './records.service.js';
import { ReviewersService } from './reviewers.service.js';
import { RETENTION_DAYS } from './tokens.js';
import { WitnessKeys } from './witness-keys.js';

/** For the API process. It never has the keys of the witness. */
@Module({})
export class EvidenceModule {
  static forRoot(identity: DynamicModule, access: DynamicModule): DynamicModule {
    return {
      module: EvidenceModule,
      imports: [identity, access],
      controllers: [
        AgentRecordsController,
        RecordsController,
        ReviewerKeysController,
        WitnessController,
      ],
      providers: [RecordsService, ContentsService, ReviewersService],
      exports: [RecordsService],
    };
  }
}

/** For the worker process. */
@Module({})
export class EvidenceWorkerModule {
  static forRoot(
    config: Pick<Config<'worker'>, 'EVIDENCE_KEYS' | 'CONTENT_RETENTION_DAYS'>,
  ): DynamicModule {
    return {
      module: EvidenceWorkerModule,
      providers: [
        { provide: WitnessKeys, useValue: new WitnessKeys(config.EVIDENCE_KEYS) },
        { provide: RETENTION_DAYS, useValue: config.CONTENT_RETENTION_DAYS },
        EvidenceWorker,
      ],
      exports: [WitnessKeys],
    };
  }
}
