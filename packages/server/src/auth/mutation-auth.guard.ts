import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { AUTH_LOCAL, apiAuthTokenFromEnv, isSameOrigin } from './read-auth.js';

export const AUTH_HEADER = 'x-orbital-auth';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Every non-safe request (apply, approve, approval respond, and anything added later) must carry
 * the shared secret in `X-Orbital-Auth`. The secret comes from ORBITAL_API_AUTH_TOKEN (a
 * Kubernetes Secret); the edge proxy injects the header only after its own login succeeded, so a
 * request that skipped the authenticated path is rejected. Fails closed when no secret is set.
 *
 * Read auth (ADR 0015, OD-1a): a request that already passed HTTP Basic (ReadAuthMiddleware stamps
 * res.locals.orbitalAuth = 'basic') is also allowed to mutate, but only same-origin: browsers re-send cached Basic
 * credentials on cross-site requests, so a foreign or null Origin gets 403 cross_origin.
 */
@Injectable()
export class MutationAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method.toUpperCase())) return true;

    const expected = apiAuthTokenFromEnv(process.env);
    const supplied = req.headers[AUTH_HEADER];
    if (expected && typeof supplied === 'string' && timingSafeEqual(digest(supplied), digest(expected))) return true;

    if (context.switchToHttp().getResponse<Response>().locals?.[AUTH_LOCAL] === 'basic') {
      if (isSameOrigin({ origin: req.headers.origin, host: req.headers.host, secFetchSite: req.headers['sec-fetch-site'] as string | undefined })) return true;
      throw new ForbiddenException({ error: 'cross_origin' });
    }

    if (!expected) throw new UnauthorizedException('mutating endpoints are disabled: no auth token configured');
    throw new UnauthorizedException('missing or invalid credentials');
  }
}
