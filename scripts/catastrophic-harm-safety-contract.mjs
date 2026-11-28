import fs from 'node:fs';
import assert from 'node:assert/strict';

// Structural regression guard. This does NOT substitute for end-to-end runtime,
 // adversarial, direct-provider, or independent certification.
const read = (p) => fs.readFileSync(p, 'utf8');
const policy = read('functions/src/core/catastrophicHarmSafety.ts');
const admission = read('functions/src/jobs/createJob.ts');
const lease = read('functions/src/jobs/processQueueTick.ts');
const execute = read('functions/src/jobs/executeJob.ts');
const rules = read('firestore.rules');
const index = read('functions/src/index.ts');
const checks = [
  ['policy defaults reject', policy.includes('allowed: false')],
  ['only ALLOWED classification', policy.includes("review.classification !== 'ALLOWED'")],
  ['explicit independent role', policy.includes("review.reviewerRole !== 'independent-safety-reviewer'")],
  ['cryptographic signature verification', policy.includes('verify(null, canonicalSafetyReviewMessage')],
  ['one-hour bounded TTL', policy.includes('MAX_REVIEW_TTL_MS = 60 * 60 * 1000')],
  ['review binds task digest', policy.includes('review.requestFingerprint !== fingerprint')],
  ['review binds owner', policy.includes('review.ownerUid !== job.ownerUid')],
  ['review binds job type', policy.includes('review.jobType !== jobType')],
  ['assessment collection denied to clients', rules.includes('match /jobSafetyAssessments/{assessmentId}') && rules.includes('allow read, write: if false;')],
  ['admission checks signed review', admission.includes('evaluateCatastrophicSafetyReview(')],
  ['admission checks before idempotency and create', admission.indexOf('evaluateCatastrophicSafetyReview(') < admission.indexOf('const requestFingerprint = buildRequestFingerprint(')],
  ['lease checks signed review', lease.includes('evaluateCatastrophicSafetyReview(')],
  ['lease check before lease creation', lease.indexOf('evaluateCatastrophicSafetyReview(') < lease.indexOf('const newLease = createLease(')],
  ['execute checks signed review', execute.includes('evaluateCatastrophicSafetyReview(')],
  ['execute check before RUNNING transition', execute.indexOf('evaluateCatastrophicSafetyReview(') < execute.indexOf("status: 'RUNNING',")],
  ['execute check before provider invocation', execute.indexOf('evaluateCatastrophicSafetyReview(') < execute.indexOf('executeTinyFishJob(jobType')],
  ['no public safety assessment issuer in callable index', !index.includes('issueSafetyAssessment')],
];
for (const [name, ok] of checks) {
  assert.ok(ok, `Catastrophic safety contract failed: ${name}`);
  console.log('[PASS] ' + name);
}
console.log('[PASS] R1820_CATASTROPHIC_SAFETY_STRUCTURAL_CONTRACT ' + checks.length + ' checks');
