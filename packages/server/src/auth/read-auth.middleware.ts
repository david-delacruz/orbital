import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AUTH_HEADER } from './mutation-auth.guard.js';
import {
  AUTH_LOCAL,
  MIN_BASIC_PASSWORD_LENGTH,
  checkCredentials,
  checkToken,
  parseBasicAuthorization,
  readAuthConfigFromEnv,
  type ReadAuthConfig,
} from './read-auth.js';

const CHALLENGE = 'Basic realm="Orbital", charset="UTF-8"';

/**
 * Opt-in read auth (ORBITAL_READ_AUTH=on, ADR 0015). Registered in AppModule.configure() on every path so it also
 * covers the static UI (served by Express middleware, which Nest guards never see) and the SSE stream. Only an exact
 * GET/HEAD /health is exempt (kubelet probes carry no credentials); it is stamped when credentials are present so the
 * controller can return the full body to an authenticated caller.
 */
@Injectable()
export class ReadAuthMiddleware implements NestMiddleware {
  private readonly config: ReadAuthConfig = readAuthConfigFromEnv(process.env);

  constructor() {
    if (this.config.enabled && this.config.misconfigured === 'password_too_short') {
      console.error(`[server] read auth misconfigured: ORBITAL_READ_AUTH_PASSWORD must be at least ${MIN_BASIC_PASSWORD_LENGTH} characters; every protected request is rejected`);
    } else if (this.config.enabled && this.config.misconfigured === 'no_credentials_configured') {
      console.error('[server] read auth misconfigured: ORBITAL_READ_AUTH=on but neither ORBITAL_READ_AUTH_USERNAME + ORBITAL_READ_AUTH_PASSWORD nor ORBITAL_API_AUTH_TOKEN is set; every protected request is rejected');
    }
  }

  use(req: Request, res: Response, next: NextFunction): void {
    const config = this.config;
    if (!config.enabled) return next();

    const method = req.method.toUpperCase();
    const exemptHealth = (method === 'GET' || method === 'HEAD') && req.path.toLowerCase() === '/health';

    const how = this.authenticate(req, config);
    if (how) res.locals[AUTH_LOCAL] = how;
    if (how || exemptHealth) return next();

    if (!config.misconfigured && config.basic) res.setHeader('WWW-Authenticate', CHALLENGE);
    res.status(401).json({ error: 'unauthorized' });
  }

  private authenticate(req: Request, config: ReadAuthConfig): 'basic' | 'token' | null {
    if (!config.enabled || config.misconfigured) return null;
    const authorization = req.headers.authorization;
    const token = req.headers[AUTH_HEADER];
    // Both comparisons always run, so a wrong credential costs the same whichever one the caller sent.
    const basicOk = config.basic ? checkCredentials(parseBasicAuthorization(authorization), config.basic) : false;
    const tokenOk = config.token ? checkToken(typeof token === 'string' ? token : undefined, config.token) : false;
    if (basicOk) return 'basic';
    if (tokenOk) return 'token';
    return null;
  }
}
