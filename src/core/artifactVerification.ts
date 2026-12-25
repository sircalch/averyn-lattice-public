// Classification of one artefact's integrity check. Pure functions: they receive the outcome of the backend's own check
// (gpaw_load_artifact) and the document's declared coverage; they never recompute a hash and never accept a hash declared by
// the frontend or by a document as proof.
//
// Two independent dimensions are kept apart:
//   1. Cryptographic result: the bytes read by the backend match the recorded SHA-256 (HASH VERIFIED), or they do not, or
//      they could not be read, or the check was not run.
//   2. Documentary coverage: whether the original manifest covers the artefact, or a later supplement added it.
// A correct hash never proves that the scientific result is reproduced. A supplement can have a correct hash and still not be
// covered by the original manifest.

import type { CoverageCategory } from "./evidenceNavigation";

export type VerificationLabel =
  | "ORIGINAL MANIFEST — HASH VERIFIED"
  | "EXTERNAL SUPPLEMENT — HASH VERIFIED"
  | "HASH VERIFIED — COVERAGE NOT RECORDED"
  | "REGISTERED HASH — NOT RECHECKED"
  | "MISSING ARTIFACT"
  | "HASH MISMATCH"
  | "NO VERIFIABLE SOURCE"
  | "UNRESOLVED RUN REFERENCE";

export type CryptographicOutcome =
  | { readonly kind: "verified"; readonly sha256: string; readonly bytes: number }
  | { readonly kind: "failed"; readonly backendMessage: string }
  | { readonly kind: "not-run" };

export interface VerificationResult {
  readonly label: VerificationLabel;
  /** The reason in plain words, from the backend message when there is one. */
  readonly reason: string;
  /** Present only when the backend returned the bytes and they matched. */
  readonly sha256: string | null;
}

/**
 * Maps a backend refusal to a label. The backend's wording is matched on its stable phrases; anything not recognised is
 * reported as NO VERIFIABLE SOURCE with the backend message, never as verified.
 */
export function labelForFailure(backendMessage: string): { label: VerificationLabel; reason: string } {
  const text = backendMessage;
  if (/changed after export/i.test(text)) return { label: "HASH MISMATCH", reason: text };
  if (/cannot be opened|could not be read|is missing|missing or cannot/i.test(text)) return { label: "MISSING ARTIFACT", reason: text };
  return { label: "NO VERIFIABLE SOURCE", reason: text };
}

/**
 * Classifies one artefact. `studyVerified` is the backend index integrity of the study: an unverified study is never checked
 * and its artefacts are reported as having no verifiable source. `runResolvable` says whether the run the artefact cites
 * exists in the document; it is reported separately and does not change the cryptographic result.
 */
export function classifyArtifact(args: {
  readonly outcome: CryptographicOutcome;
  readonly coverage: CoverageCategory;
  readonly studyVerified: boolean;
  readonly runResolvable: boolean;
}): { primary: VerificationResult; runReference: VerificationLabel | null } {
  const runReference: VerificationLabel | null = args.runResolvable ? null : "UNRESOLVED RUN REFERENCE";
  if (!args.studyVerified) {
    return {
      primary: { label: "NO VERIFIABLE SOURCE", reason: "The study integrity is not verified by the backend, so its artefacts are not checked.", sha256: null },
      runReference,
    };
  }
  switch (args.outcome.kind) {
    case "not-run":
      return { primary: { label: "REGISTERED HASH — NOT RECHECKED", reason: "The bytes have not been read and checked in this session.", sha256: null }, runReference };
    case "failed": {
      const failure = labelForFailure(args.outcome.backendMessage);
      return { primary: { label: failure.label, reason: failure.reason, sha256: null }, runReference };
    }
    case "verified": {
      if (args.coverage === "original_manifest") {
        return { primary: { label: "ORIGINAL MANIFEST — HASH VERIFIED", reason: "The bytes match the recorded hash and the original manifest covers this file.", sha256: args.outcome.sha256 }, runReference };
      }
      if (args.coverage === "external_supplement") {
        return { primary: { label: "EXTERNAL SUPPLEMENT — HASH VERIFIED", reason: "The bytes match the recorded hash. This file was added after the original manifest; the hash does not extend the manifest's coverage.", sha256: args.outcome.sha256 }, runReference };
      }
      return { primary: { label: "HASH VERIFIED — COVERAGE NOT RECORDED", reason: "The bytes match the recorded hash. The document does not say whether the original manifest covers this file.", sha256: args.outcome.sha256 }, runReference };
    }
  }
}
