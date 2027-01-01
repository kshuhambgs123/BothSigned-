import { Module, type DynamicModule } from '@nestjs/common';
import { VerificationWorker } from './verification.worker.js';

/** Built-in checks. Only in the worker process: the API never looks at what was delivered. */
@Module({})
export class VerificationWorkerModule {
  static forRoot(evidence: DynamicModule): DynamicModule {
    return {
      module: VerificationWorkerModule,
      imports: [evidence],
      providers: [VerificationWorker],
    };
  }
}
