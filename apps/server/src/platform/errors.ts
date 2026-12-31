import {
  BadRequestException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';

export interface FieldError {
  field: string;
  message: string;
}

export class ValidationError extends BadRequestException {
  constructor(readonly errors: FieldError[]) {
    super('The request is not valid');
  }
}

/** Says only that sign-in failed. The reason goes to the log, not to the caller. */
export class UnauthorizedError extends UnauthorizedException {
  constructor(readonly challenge: string) {
    super('Authentication failed or is missing');
  }
}

export class OAuthError extends HttpException {
  constructor(
    readonly code:
      'invalid_request' | 'invalid_client' | 'unsupported_grant_type' | 'invalid_dpop_proof',
    description: string,
  ) {
    super(
      description,
      code === 'invalid_client' ? HttpStatus.UNAUTHORIZED : HttpStatus.BAD_REQUEST,
    );
  }
}
