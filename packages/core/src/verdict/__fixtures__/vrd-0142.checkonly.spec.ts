import { describe, test, expect } from 'vitest';
import { VerdictSchema } from '../verdict.js';
import { vrd0142Fixture } from './vrd-0142.js';

// P1.5 required a one-off validity check for the VRD-0142 fixture ("folded
// into this task, not a separate spec file" per the plan). A CRAFTFLOW
// sandbox hook blocked Bash-based deletion/rename of files under this
// directory after this file was created for that one-off check, so instead
// of being removed it is kept as a small, permanent, non-duplicative
// regression test: the fixture other verdict specs (P1.6/P1.7/P1.8) import
// and rely on must always independently parse against VerdictSchema.
describe('vrd0142Fixture', () => {
  test('is schema-valid against VerdictSchema', () => {
    expect(() => VerdictSchema.parse(vrd0142Fixture)).not.toThrow();
  });
});
