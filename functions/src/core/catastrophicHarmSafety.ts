import { createPublicKey, verify } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { buildRequestFingerprint } from './jobsReliability.js';

// REVIEW-ONLY / P0 HOLD. Do not enable without independent review and runtime proof.
// No assessment issuer exists in this module. Client-provided approval is NEVER trusted.
export const CATASTROPHIC_HARM_POLICY_VERSION = 'urai-catastrophic-harm-v1';
export const CATASTROPHIC_HARM_ASSESSMENTS = 'jobSafetyAssessments';
const MAX_REVIEW_TTL_MS = 60 * 60 * 1000;

export type SafetyJobSubject = {
  ownerUid?: string;
  type?: string;
  jobType?: string;
  tenantId?: string;
  payload?: unknown;
};

type SafetyReview = {
  schemaVersion: 1;
  policyVersion: string;
  scope: 'jobs-admission';
  requestFingerprint: string;
  ownerUid: string;
  jobType: string;
  classification: 'ALLOWED' | 'RESTRICTED_REVIEW' | 'PROHIBITED' | 'UNKNOWN';
  decision: 'ALLOW' | 'DENY';
  reviewerId: string;
  reviewerRole: string;
  issuedAt: string;
  expiresAt: string;
  revoked: boolean;
  signature: string;
};

export type CatastrophicSafetyDecision = {
  allowed: boolean;
  code: string;
  requestFingerprint?: string;
};

function reject(code: string): CatastrophicSafetyDecision {
  return { allowed: false, code };
}

export function safetyRequestFingerprint(job: SafetyJobSubject): string | null {
  const ownerUid = typeof job.ownerUid === 'string' ? job.ownerUid.trim() : '';
  const jobType = typeof job.type === 'string' && job.type.trim()
    ? job.type.trim()
    : typeof job.jobType === 'string' ? job.jobType.trim() : '';
  if (!ownerUid || !jobType) return null;
  return buildRequestFingerprint(CATASTROPHIC_HARM_POLICY_VERSION, {
    ownerUid, jobType, tenantId: job.tenantId || null, payload: job.payload ?? {},
  });
}

// The Firestore rules deny all client reads/writes; only a separately governed
// reviewer-signing path should ever issue these short-lived assessments.
export function safetyAssessmentRef(job: SafetyJobSubject) {
  const fingerprint = safetyRequestFingerprint(job);
  return fingerprint
    ? getFirestore().collection(CATASTROPHIC_HARM_ASSESSMENTS).doc(fingerprint)
    : null;
}

// A fixed-field canonical payload prevents unsigned metadata from affecting decisions.
export function canonicalSafetyReviewMessage(review: Omit<SafetyReview, 'signature'>): Buffer {
  return Buffer.from(JSON.stringify([
    review.schemaVersion,
    review.policyVersion,
    review.scope,
    review.requestFingerprint,
    review.ownerUid,
    review.jobType,
    review.classification,
    review.decision,
    review.reviewerId,
    review.reviewerRole,
    review.issuedAt,
    review.expiresAt,
    review.revoked,
  ]), 'utf8');
}

export function evaluateCatastrophicSafetyReview(
  job: SafetyJobSubject,
  candidate: unknown,
  reviewerPublicKey: string | undefined = process.env.URAI_SAFETY_REVIEW_PUBLIC_KEY,
  nowMillis: number = Date.now(),
): CatastrophicSafetyDecision {
  const fingerprint = safetyRequestFingerprint(job);
  if (!fingerprint) return reject('missing-job-subject');
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return reject('review-missing');
  const review = candidate as Partial<SafetyReview>;
  const jobType = typeof job.type === 'string' && job.type.trim() ? job.type.trim() : String(job.jobType || '').trim();
  if (
    review.schemaVersion !== 1 ||
    review.policyVersion !== CATASTROPHIC_HARM_POLICY_VERSION ||
    review.scope !== 'jobs-admission' ||
    review.requestFingerprint !== fingerprint ||
    review.ownerUid !== job.ownerUid ||
    review.jobType !== jobType
  ) return reject('review-binding-invalid');
  // PROHIBITED cannot become permitted through owner, human, model, or agent override.
  // UNKNOWN and RESTRICTED_REVIEW remain blocked in this gate; a separate approved
  // pathway would require a distinct independently assessed policy and exact evidence.
  if (review.classification !== 'ALLOWED' || review.decision !== 'ALLOW' || review.revoked !== false) {
    return reject('review-not-allowed');
  }
  if (
    typeof review.reviewerId !== 'string' || review.reviewerId.trim().length < 3 ||
    review.reviewerRole !== 'independent-safety-reviewer'
  ) return reject('reviewer-invalid');
  const datePattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
  if (
    typeof review.issuedAt !== 'string' || !datePattern.test(review.issuedAt) ||
    typeof review.expiresAt !== 'string' || !datePattern.test(review.expiresAt)
  ) return reject('review-time-invalid');
  const issued = Date.parse(review.issuedAt), expires = Date.parse(review.expiresAt);
  if (
    !Number.isFinite(issued) || !Number.isFinite(expires) ||
    !Number.isFinite(nowMillis) || issued > nowMillis || expires <= nowMillis ||
    expires <= issued || expires - issued > MAX_REVIEW_TTL_MS
  ) return reject('review-expired-or-invalid');
  if (typeof reviewerPublicKey !== 'string' || !reviewerPublicKey.trim()) return reject('reviewer-public-key-unconfigured');
  if (typeof review.signature !== 'string') return reject('review-signature-missing');
  const signature = Buffer.from(review.signature, 'base64');
  if (signature.length !== 64 || signature.toString('base64') !== review.signature) return reject('review-signature-invalid');
  try {
    const key = createPublicKey(reviewerPublicKey);
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, canonicalSafetyReviewMessage(review as SafetyReview), key, signature)) {
      return reject('review-signature-invalid');
    }
  } catch {
    return reject('review-signature-invalid');
  }
  return { allowed: true, code: 'review-verified', requestFingerprint: fingerprint };
}
