import {
  ForbiddenException,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Logger } from 'pino';
import {
  ACCESS_RULE,
  hasPermission,
  type AccessRule,
  type AuthenticatedRequest,
} from '../platform/access.js';
import { UnauthorizedError } from '../platform/errors.js';
import { LOGGER } from '../platform/tokens.js';
import { OrganizationsService } from './organizations.service.js';
import { RejectedCredential, TokensService } from './tokens.service.js';

const DPOP_CHALLENGE = 'DPoP error="invalid_token", algs="Ed25519 EdDSA ES256"';

/** Runs before every route. Access must be declared, so a forgotten rule refuses everyone. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(OrganizationsService) private readonly organizations: OrganizationsService,
    @Inject(TokensService) private readonly tokens: TokensService,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!rule) throw new ForbiddenException();
    if (rule.allow === 'public') return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [scheme, credential, ...rest] = (request.headers.authorization ?? '').split(' ');
    const well = credential !== undefined && rest.length === 0;

    if (rule.allow === 'agent') {
      if (!well || scheme?.toLowerCase() !== 'dpop') throw new UnauthorizedError(DPOP_CHALLENGE);
      const proof = request.headers['dpop'];
      try {
        request.principal = await this.tokens.authenticateToken(
          credential,
          typeof proof === 'string' ? proof : undefined,
          { method: request.method, path: request.originalUrl.split('?')[0] ?? '' },
        );
        return true;
      } catch (error) {
        if (!(error instanceof RejectedCredential)) throw error;
        this.logger.warn({ reason: error.message, requestId: request.id }, 'Agent refused');
        throw new UnauthorizedError(DPOP_CHALLENGE);
      }
    }

    const developer =
      well && scheme?.toLowerCase() === 'bearer'
        ? await this.organizations.authenticate(credential)
        : null;
    if (!developer) {
      this.logger.warn({ requestId: request.id }, 'API key refused');
      throw new UnauthorizedError('Bearer');
    }
    if (!hasPermission(developer.role, rule.permission)) {
      throw new ForbiddenException('Your role does not allow this');
    }
    request.principal = developer;
    return true;
  }
}
