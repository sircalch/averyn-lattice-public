// Frontend side of the persistent campaign-plan store (Rust: src-tauri/src/scientific_plans.rs). A stored plan is a planning
// document that states it has not started. Saving never starts a calculation and never contacts an engine.

import { invoke } from "@tauri-apps/api/core";
import { parseStoreListing, type StoreListing } from "./storeListing";

export const PLAN_STORE_SCHEMA = "averyn.campaign-plan/1";

export class PlanStoreError extends Error {}

/** Timestamp in the form the backend accepts: UTC, whole seconds, trailing Z. */
export function utcSeconds(now: Date = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Identifier allowed by the backend: "plan-" then lowercase letters, digits or hyphens, at most 64 characters. */
export function newPlanId(now: Date = new Date(), random: () => number = Math.random): string {
  const stamp = utcSeconds(now).replace(/[^0-9]/g, "").slice(0, 14);
  const suffix = Math.floor(random() * 36 ** 4).toString(36).padStart(4, "0");
  return `plan-${stamp}-${suffix}`;
}

export interface StoredPlanSummary {
  readonly plan_id: string;
  readonly kind: string;
  readonly created_utc: string;
  readonly status: string;
  readonly material_id: string;
  readonly calculations: ReadonlyArray<Record<string, unknown>>;
  readonly [field: string]: unknown;
}

function isPlanShape(value: unknown): value is StoredPlanSummary {
  if (typeof value !== "object" || value === null) return false;
  const plan = value as Partial<StoredPlanSummary>;
  return plan.schema === PLAN_STORE_SCHEMA && typeof plan.plan_id === "string" && typeof plan.status === "string" && Array.isArray(plan.calculations);
}

/** Valid plans plus the entries the backend rejected. A global failure rejects the promise. */
export async function listCampaignPlans(): Promise<StoreListing<StoredPlanSummary>> {
  const raw = await invoke<unknown>("list_campaign_plans");
  try {
    return parseStoreListing(raw, (item) => {
      if (!isPlanShape(item)) throw new PlanStoreError("A stored plan has an unexpected shape.");
      return item;
    });
  } catch (error) {
    throw new PlanStoreError(error instanceof Error ? error.message : "The plan list has an unexpected shape.");
  }
}

export async function loadCampaignPlan(id: string): Promise<StoredPlanSummary> {
  const raw = await invoke<unknown>("load_campaign_plan", { id });
  if (!isPlanShape(raw)) throw new PlanStoreError("The stored plan has an unexpected shape.");
  return raw;
}

export async function createCampaignPlan(plan: Record<string, unknown>): Promise<string> {
  const id = await invoke<unknown>("create_campaign_plan", { plan });
  if (typeof id !== "string" || id !== plan.plan_id) throw new PlanStoreError("The backend did not confirm the plan identifier.");
  return id;
}

export async function discardCampaignPlan(id: string): Promise<boolean> {
  const removed = await invoke<unknown>("discard_campaign_plan", { id });
  if (typeof removed !== "boolean") throw new PlanStoreError("The backend did not confirm the discard.");
  return removed;
}

/** Copy of a stored plan under a new identifier and creation time. The original is never changed. */
export function duplicatePlanDocument(original: StoredPlanSummary, now: Date = new Date(), random: () => number = Math.random): Record<string, unknown> {
  return { ...original, plan_id: newPlanId(now, random), created_utc: utcSeconds(now), duplicated_from: original.plan_id };
}
