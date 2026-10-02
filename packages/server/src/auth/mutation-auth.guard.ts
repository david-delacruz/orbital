import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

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
 */
@Injectable()
export class MutationAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method.toUpperCase())) return true;

    const expected = process.env.ORBITAL_API_AUTH_TOKEN;
    if (!expected) throw new UnauthorizedException('mutating endpoints are disabled: no auth token configured');

    const supplied = req.headers[AUTH_HEADER];
    if (typeof supplied !== 'string' || !timingSafeEqual(digest(supplied), digest(expected))) {
      throw new UnauthorizedException('missing or invalid credentials');
    }
    return true;
  }
}
