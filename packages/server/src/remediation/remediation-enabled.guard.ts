import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { isRemediationEnabled } from './remediation-enabled.js';

/**
 * Makes the apply/approval proxy routes behave as absent when remediation is not installed
 * (docs/decisions/0010 D3). It is a controller-level guard, so it runs after the global
 * MutationAuthGuard: unauthenticated mutations still get 401 first.
 */
@Injectable()
export class RemediationEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (!isRemediationEnabled()) {
      throw new NotFoundException({
        error: 'remediation_disabled',
        message: 'Remediation is not installed (remediation.enabled=false).',
      });
    }
    return true;
  }
}
