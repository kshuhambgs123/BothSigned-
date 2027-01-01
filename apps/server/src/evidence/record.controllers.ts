import {
  consistencySchema,
  contentSchema,
  envelopeSchema,
  type Consistency,
} from '@bothsigned/evidence';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  AgentOnly,
  Allow,
  Caller,
  Public,
  type AgentPrincipal,
  type DeveloperPrincipal,
} from '../platform/access.js';
import type { Db } from '../platform/database.js';
import { Documented } from '../platform/documented.js';
import { BINARY } from '../platform/http-app.js';
import { StricterRateLimit } from '../platform/rate-limit.js';
import { DATABASE } from '../platform/tokens.js';
import { pageQuery, uuid, Valid } from '../platform/validation.js';
import { ContentsService } from './contents.service.js';
import { consistencyProof, latestCheckpoint } from './merkle-log.js';
import { RecordError } from './record-log.js';
import { RecordsService, type Submission } from './records.service.js';
import * as shape from './responses.js';
import { ReviewersService } from './reviewers.service.js';

const hash = z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lowercase hex characters');
const hashParam = new Valid(hash);
const submission = z.strictObject({
  envelope: envelopeSchema.describe('The signed statement as a DSSE envelope'),
  contents: z
    .array(contentSchema)
    .max(200)
    .default([])
    .describe('What new commitments stand for. Larger data can be uploaded afterwards'),
});
const countersignature = z.strictObject({
  statement: hash.describe('The hash of the agreement, to show that you signed what you read'),
  signature: envelopeSchema.shape.signatures.element,
});
const filter = z.strictObject({
  limit: pageQuery.shape.limit,
  before: z.uuid().optional().describe('The ID of the last record you have'),
  role: z.enum(['requester', 'provider', 'verifier']).optional(),
  waiting: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true')
    .describe('true: only records where it is your turn'),
});
type Filter = z.output<typeof filter>;
const exportQuery = z.strictObject({
  data: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true')
    .describe('Include the stored data, not only its description'),
});
const list = z.strictObject({ items: z.array(shape.summary) });

/** Never shown by a browser, whatever a stranger has put into it. */
function sendFile(response: Response, data: Buffer): void {
  response
    .set({
      'content-type': BINARY,
      'content-disposition': 'attachment',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    })
    .send(data);
}

/** For the agents that take part in a task. */
@AgentOnly()
@Controller({ path: 'agent/records', version: '1' })
export class AgentRecordsController {
  constructor(
    @Inject(RecordsService) private readonly records: RecordsService,
    @Inject(ContentsService) private readonly contents: ContentsService,
  ) {}

  @Post()
  @Documented('Propose an agreement that you have signed', shape.record)
  propose(
    @Caller() caller: AgentPrincipal,
    @Body(new Valid(submission)) body: z.output<typeof submission>,
  ) {
    return this.records.propose(caller, body satisfies Submission);
  }

  @Get()
  @Documented('Records you take part in, newest first', list)
  async list(@Caller() caller: AgentPrincipal, @Query(new Valid(filter)) query: Filter) {
    return { items: await this.records.list(caller, query) };
  }

  @Get(':id')
  @Documented('A record, verified now', shape.record)
  get(@Caller() caller: AgentPrincipal, @Param('id', uuid) id: string) {
    return this.records.get(caller, id);
  }

  @Get(':id/history')
  @Documented('Every statement, and when it was received', shape.history)
  async history(@Caller() caller: AgentPrincipal, @Param('id', uuid) id: string) {
    return { items: await this.records.history(caller, id) };
  }

  @Get(':id/bundle')
  @Documented('The record as a file for the offline verifier', shape.bundle)
  bundle(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Query(new Valid(exportQuery)) query: z.output<typeof exportQuery>,
  ) {
    return this.records.bundle(caller, id, query.data);
  }

  @Post(':id/signatures')
  @HttpCode(200)
  @Documented('Sign the same agreement, as the provider', shape.record)
  countersign(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(countersignature)) body: z.output<typeof countersignature>,
  ) {
    return this.records.countersign(caller, id, body);
  }

  @Post(':id/statements')
  @HttpCode(200)
  @Documented('Add a signed event, delivery, verdict or outcome', shape.record)
  submit(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(submission)) body: z.output<typeof submission>,
  ) {
    return this.records.submit(caller, id, body);
  }

  @Put(':id/contents/:commitment')
  @HttpCode(204)
  @Documented('Upload the data of a content you described', null, { upload: BINARY })
  async upload(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Param('commitment', hashParam) commitment: string,
    @Req() request: Request,
  ): Promise<void> {
    const body: unknown = request.body;
    if (!Buffer.isBuffer(body)) throw new BadRequestException(`Send the data as ${BINARY}`);
    await this.contents.upload(caller, id, commitment, body);
  }

  @Get(':id/contents/:commitment')
  @Documented('Download the data of a content', null, { download: BINARY })
  async download(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Param('commitment', hashParam) commitment: string,
    @Res() response: Response,
  ): Promise<void> {
    sendFile(response, await this.contents.read(caller, id, commitment));
  }
}

const holdInput = z.strictObject({
  until: z.iso
    .datetime({ offset: true })
    .transform((v) => new Date(v))
    .refine((d) => d.getTime() > Date.now(), 'must be in the future')
    .refine((d) => d.getTime() < Date.now() + 731 * 86_400_000, 'must be within two years'),
});

/**
 * For people. With `records:manage`, all records of the organization. Otherwise only those that
 * name the person as a reviewer.
 */
@Controller({ path: 'records', version: '1' })
export class RecordsController {
  constructor(
    @Inject(RecordsService) private readonly records: RecordsService,
    @Inject(ContentsService) private readonly contents: ContentsService,
  ) {}

  @Get()
  @Allow('records:review')
  @Documented('Records of your organization, or those you review, newest first', list)
  async list(@Caller() caller: DeveloperPrincipal, @Query(new Valid(filter)) query: Filter) {
    return { items: await this.records.list(caller, query) };
  }

  @Get(':id')
  @Allow('records:review')
  @Documented('A record, verified now', shape.record)
  get(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.records.get(caller, id);
  }

  @Get(':id/history')
  @Allow('records:review')
  @Documented('Every statement, and when it was received', shape.history)
  async history(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return { items: await this.records.history(caller, id) };
  }

  @Get(':id/bundle')
  @Allow('records:review')
  @Documented('The record as a file for the offline verifier', shape.bundle)
  bundle(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Query(new Valid(exportQuery)) query: z.output<typeof exportQuery>,
  ) {
    return this.records.bundle(caller, id, query.data);
  }

  @Post(':id/statements')
  @HttpCode(200)
  @Allow('records:review')
  @Documented('Add a verdict that you signed as a reviewer', shape.record)
  submit(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(submission)) body: z.output<typeof submission>,
  ) {
    return this.records.submit(caller, id, body);
  }

  @Get(':id/contents/:commitment')
  @Allow('records:review')
  @Documented('Download the data of a content', null, { download: BINARY })
  async download(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Param('commitment', hashParam) commitment: string,
    @Res() response: Response,
  ): Promise<void> {
    sendFile(response, await this.contents.read(caller, id, commitment));
  }

  @Delete(':id/contents/:commitment')
  @HttpCode(204)
  @Allow('records:manage')
  @Documented('Delete a content of your organization forever. Signatures stay valid', null)
  delete(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Param('commitment', hashParam) commitment: string,
  ): Promise<void> {
    return this.contents.delete(caller, id, commitment);
  }

  @Put(':id/hold')
  @Allow('records:manage')
  @Documented('Keep the contents from being deleted', z.strictObject({ until: z.iso.datetime() }))
  hold(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(holdInput)) body: z.output<typeof holdInput>,
  ) {
    return this.contents.hold(caller, id, body.until);
  }

  @Delete(':id/hold')
  @HttpCode(204)
  @Allow('records:manage')
  @Documented('End the hold of your organization', null)
  release(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string): Promise<void> {
    return this.contents.release(caller, id);
  }
}

const newReviewerKey = z.strictObject({
  publicKey: z.record(z.string(), z.unknown()),
  proof: z
    .base64()
    .max(200)
    .describe('Your signature of the text in docs/EVIDENCE.md, which names you and the key'),
});

@Controller({ path: 'reviewer-keys', version: '1' })
export class ReviewerKeysController {
  constructor(@Inject(ReviewersService) private readonly reviewers: ReviewersService) {}

  @Post()
  @Allow('records:review')
  @Documented('Register a key with which you sign verdicts yourself', shape.reviewerKey)
  register(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(newReviewerKey)) body: z.output<typeof newReviewerKey>,
  ) {
    return this.reviewers.register(caller, body.publicKey, body.proof);
  }

  @Get()
  @Allow('records:review')
  @Documented('Your own keys', z.strictObject({ items: z.array(shape.reviewerKey) }))
  async list(@Caller() caller: DeveloperPrincipal) {
    return { items: await this.reviewers.list(caller) };
  }

  @Delete(':keyId')
  @HttpCode(204)
  @Allow('records:review')
  @Documented('Revoke one of your keys forever', null)
  revoke(
    @Caller() caller: DeveloperPrincipal,
    @Param('keyId', hashParam) keyId: string,
  ): Promise<void> {
    return this.reviewers.revoke(caller, keyId);
  }
}

const size = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const consistencyQuery = z.strictObject({ first: size, second: size });

/** Public, so that anyone can watch the log. It contains hashes only. */
@Public()
@Controller({ version: '1' })
export class WitnessController {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(RecordsService) private readonly records: RecordsService,
  ) {}

  @Get('witness')
  @Documented('How agreements name this server, and its public keys', shape.witness)
  witness() {
    return this.records.witness();
  }

  @Get('log/checkpoint')
  @Documented('The signed state of the log. Keep it to notice later changes', envelopeSchema)
  async checkpoint() {
    const latest = await latestCheckpoint(this.db);
    if (!latest) throw new RecordError('not_found', 'The log is empty');
    return latest.envelope;
  }

  @Get('log/consistency')
  @StricterRateLimit(5)
  @Documented('Proof that the log only grew between two checkpoints', consistencySchema)
  async consistency(
    @Query(new Valid(consistencyQuery)) { first, second }: z.output<typeof consistencyQuery>,
  ): Promise<Consistency> {
    const latest = await latestCheckpoint(this.db);
    if (first > second || second > Number(latest?.size ?? 0)) {
      throw new BadRequestException('first must not be above second, nor second above the log');
    }
    return consistencyProof(this.db, first, second);
  }
}
