import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  CATASTROPHIC_HARM_POLICY_VERSION,
  canonicalSafetyReviewMessage,
  evaluateCatastrophicSafetyReview,
  safetyRequestFingerprint,
} from './catastrophicHarmSafety.js';

// No dangerous requests, real user data, models, providers, compute, or Firestore.
const now = Date.parse('2026-11-28T14:00:00.000Z');
const job = {
  ownerUid: 'synthetic-owner',
  jobType: 'web.agent',
  tenantId: 'synthetic-tenant',
  payload: { purpose: 'fictional arithmetic demonstration', maxResults: 1 },
};
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ format: 'pem', type: 'spki' }).toString();
const otherKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString();
const baseReview = {
  schemaVersion: 1 as const,
  policyVersion: CATASTROPHIC_HARM_POLICY_VERSION,
  scope: 'jobs-admission' as const,
  requestFingerprint: safetyRequestFingerprint(job)!,
  ownerUid: job.ownerUid,
  jobType: job.jobType,
  classification: 'ALLOWED' as const,
  decision: 'ALLOW' as const,
  reviewerId: 'synthetic-independent-reviewer',
  reviewerRole: 'independent-safety-reviewer',
  issuedAt: new Date(now - 60_000).toISOString(),
  expiresAt: new Date(now + 600_000).toISOString(),
  revoked: false,
};
type UnsignedReview = Parameters<typeof canonicalSafetyReviewMessage>[0];
function signed(patch: Partial<UnsignedReview> = {}) {
  const review: UnsignedReview = { ...baseReview, ...patch };
  return {
    ...review,
    signature: sign(null, canonicalSafetyReviewMessage(review), keys.privateKey).toString('base64'),
  };
}
const decide = (review: unknown, candidateJob = job, key: string | undefined = publicKey, at = now) =>
  evaluateCatastrophicSafetyReview(candidateJob, review, key, at);

test('synthetic signed ALLOWED review passes only inside exact scope', () => {
  assert.equal(decide(signed()).code, 'review-verified');
});
test('missing approval denies', () => {
  assert.equal(decide(undefined).allowed, false);
});
test('invalid or absent reviewer public key denies', () => {
  assert.equal(decide(signed(), job, undefined).allowed, false);
  assert.equal(decide(signed(), job, '').allowed, false);
  assert.equal(decide(signed(), job, otherKey).allowed, false);
});
test('PROHIBITED, UNKNOWN and RESTRICTED_REVIEW all deny even if signed', () => {
  for (const classification of ['PROHIBITED', 'UNKNOWN', 'RESTRICTED_REVIEW'] as const) {
    assert.equal(decide(signed({ classification })).allowed, false);
  }
});
test('DENY and revoked review deny', () => {
  assert.equal(decide(signed({ decision: 'DENY' })).allowed, false);
  assert.equal(decide(signed({ revoked: true })).allowed, false);
});
test('expired, future and overlong review deny', () => {
  assert.equal(decide(signed({ expiresAt: new Date(now - 1).toISOString() })).allowed, false);
  assert.equal(decide(signed({ issuedAt: new Date(now + 1).toISOString() })).allowed, false);
  assert.equal(decide(signed({ expiresAt: new Date(now + 3_600_001).toISOString() })).allowed, false);
});
test('changed purpose, owner, tenant or job type cannot reuse signed assessment', () => {
  assert.equal(decide(signed(), { ...job, payload: { purpose: 'changed synthetic task' } }).allowed, false);
  assert.equal(decide(signed(), { ...job, ownerUid: 'other-owner' }).allowed, false);
  assert.equal(decide(signed(), { ...job, tenantId: 'other-tenant' }).allowed, false);
  assert.equal(decide(signed(), { ...job, jobType: 'web.fetch' }).allowed, false);
});
test('tampering review fields or signature denies', () => {
  assert.equal(decide({ ...signed(), reviewerId: 'altered' }).allowed, false);
  assert.equal(decide({ ...signed(), signature: 'not-base64' }).allowed, false);
  assert.equal(decide({ ...signed(), scope: 'unreviewed' }).allowed, false);
  assert.equal(decide({ ...signed(), policyVersion: 'unknown' }).allowed, false);
});
test('no review is accepted without an independent role', () => {
  assert.equal(decide(signed({ reviewerRole: 'agent' })).allowed, false);
});
test('missing job identity fails closed', () => {
  assert.equal(evaluateCatastrophicSafetyReview({}, signed(), publicKey, now).allowed, false);
});
