import { describe, expect, it } from "vitest";
import { classifyArtifact, labelForFailure, type CryptographicOutcome } from "./artifactVerification";

// Outcomes are the backend's own wording (src-tauri/src/gpaw_studies.rs). The tests check classification, not physics.
const verified: CryptographicOutcome = { kind: "verified", sha256: "a".repeat(64), bytes: 10 };

describe("a verified hash is only shown when the backend returned the bytes", () => {
  it("an original-manifest artefact with matching bytes is ORIGINAL MANIFEST — HASH VERIFIED, with its hash", () => {
    const { primary, runReference } = classifyArtifact({ outcome: verified, coverage: "original_manifest", studyVerified: true, runResolvable: true });
    expect(primary.label).toBe("ORIGINAL MANIFEST — HASH VERIFIED");
    expect(primary.sha256).toBe("a".repeat(64));
    expect(runReference).toBeNull();
  });

  it("an external supplement with matching bytes keeps the supplement label, not the manifest one", () => {
    const { primary } = classifyArtifact({ outcome: verified, coverage: "external_supplement", studyVerified: true, runResolvable: false });
    expect(primary.label).toBe("EXTERNAL SUPPLEMENT — HASH VERIFIED");
    expect(primary.reason).toContain("does not extend the manifest's coverage");
  });

  it("a verified hash with no recorded coverage says the coverage is not recorded", () => {
    const { primary } = classifyArtifact({ outcome: verified, coverage: "not_recorded", studyVerified: true, runResolvable: true });
    expect(primary.label).toBe("HASH VERIFIED — COVERAGE NOT RECORDED");
  });
});

describe("a failed or unrun check never shows a hash as verified", () => {
  it("a hash that was not rechecked is REGISTERED HASH — NOT RECHECKED and carries no sha256", () => {
    const { primary } = classifyArtifact({ outcome: { kind: "not-run" }, coverage: "original_manifest", studyVerified: true, runResolvable: true });
    expect(primary.label).toBe("REGISTERED HASH — NOT RECHECKED");
    expect(primary.sha256).toBeNull();
  });

  it("a backend 'changed after export' refusal is HASH MISMATCH, with the backend's reason", () => {
    const { primary } = classifyArtifact({ outcome: { kind: "failed", backendMessage: "The artifact file changed after export and is not shown." }, coverage: "original_manifest", studyVerified: true, runResolvable: true });
    expect(primary.label).toBe("HASH MISMATCH");
    expect(primary.sha256).toBeNull();
    expect(primary.reason).toContain("changed after export");
  });

  it("a file that cannot be opened is MISSING ARTIFACT", () => {
    expect(labelForFailure("A study file is missing or cannot be opened.").label).toBe("MISSING ARTIFACT");
  });

  it("an unrecognised refusal is NO VERIFIABLE SOURCE, never verified", () => {
    const { primary } = classifyArtifact({ outcome: { kind: "failed", backendMessage: "The artifact is not listed for this study." }, coverage: "original_manifest", studyVerified: true, runResolvable: true });
    expect(primary.label).toBe("NO VERIFIABLE SOURCE");
    expect(primary.sha256).toBeNull();
  });

  it("an oversize artefact is refused as NO VERIFIABLE SOURCE, with the size reason", () => {
    const { primary } = classifyArtifact({ outcome: { kind: "failed", backendMessage: "A study file exceeds its size limit and is refused." }, coverage: "original_manifest", studyVerified: true, runResolvable: true });
    expect(primary.label).toBe("NO VERIFIABLE SOURCE");
    expect(primary.reason).toContain("exceeds its size limit");
  });

  it("a redirected or junction folder is refused as NO VERIFIABLE SOURCE", () => {
    const { primary } = classifyArtifact({ outcome: { kind: "failed", backendMessage: "The artifacts folder is a redirect or is not a folder and is refused." }, coverage: "original_manifest", studyVerified: true, runResolvable: true });
    expect(primary.label).toBe("NO VERIFIABLE SOURCE");
  });
});

describe("an unverified study is never checked", () => {
  it("even a matching-looking outcome is NO VERIFIABLE SOURCE when the study integrity is not verified", () => {
    const { primary } = classifyArtifact({ outcome: verified, coverage: "original_manifest", studyVerified: false, runResolvable: true });
    expect(primary.label).toBe("NO VERIFIABLE SOURCE");
    expect(primary.sha256).toBeNull();
  });
});

describe("the run reference is a separate dimension from the cryptographic result", () => {
  it("an unresolvable run reference is reported on its own, and the verified hash stays verified", () => {
    const { primary, runReference } = classifyArtifact({ outcome: verified, coverage: "external_supplement", studyVerified: true, runResolvable: false });
    expect(runReference).toBe("UNRESOLVED RUN REFERENCE");
    expect(primary.label).toBe("EXTERNAL SUPPLEMENT — HASH VERIFIED");
  });
});
