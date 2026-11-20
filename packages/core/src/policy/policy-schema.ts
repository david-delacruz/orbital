// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/policy-schema/src/index.ts
/**
 * policy-schema (ported from shield's policy-schema package)
 *
 * JSON Schema and TypeScript types for SHIELD policies
 */

import schema from './shield-schema.json';

export { schema };
export { schema as shieldSchema };

// Re-export schema for use in validators and type generators
export default schema;
