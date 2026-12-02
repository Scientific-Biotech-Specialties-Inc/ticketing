/**
 * Branch health: the one place that turns a branch's figures into a health label.
 *
 * Rule (SLA compliance for the selected period):
 *   no tickets in the period     -> "No Data"   (nothing to measure, never a made up 100%)
 *   compliance >= 92%            -> "Healthy"
 *   compliance >= 88% and < 92%  -> "Attention"
 *   compliance < 88%             -> "Critical"
 */
export const HEALTHY_MIN_SLA_PERCENT = 92;
export const ATTENTION_MIN_SLA_PERCENT = 88;

/** Organization-wide SLA compliance target shown on the dashboard. */
export const SLA_TARGET_PERCENT = 90;

export const BRANCH_HEALTH = Object.freeze({
  CRITICAL: 'Critical',
  ATTENTION: 'Attention',
  HEALTHY: 'Healthy',
  NO_DATA: 'No Data',
});

/** Worst first. Lower rank sorts earlier. */
const HEALTH_RANK = {
  [BRANCH_HEALTH.CRITICAL]: 0,
  [BRANCH_HEALTH.ATTENTION]: 1,
  [BRANCH_HEALTH.HEALTHY]: 2,
  [BRANCH_HEALTH.NO_DATA]: 3,
};

const HEALTH_BADGE_VARIANT = {
  [BRANCH_HEALTH.CRITICAL]: 'medium-destructive',
  [BRANCH_HEALTH.ATTENTION]: 'medium-warning',
  [BRANCH_HEALTH.HEALTHY]: 'medium-success',
  [BRANCH_HEALTH.NO_DATA]: 'medium-muted',
};

const HEALTH_TEXT_CLASS = {
  [BRANCH_HEALTH.CRITICAL]: 'text-rose-600',
  [BRANCH_HEALTH.ATTENTION]: 'text-amber-600',
  [BRANCH_HEALTH.HEALTHY]: 'text-emerald-600',
  [BRANCH_HEALTH.NO_DATA]: 'text-slate-muted',
};

/** Health label from an SLA compliance percentage alone. */
export function healthFromSlaCompliance(slaCompliance) {
  const sla = Number(slaCompliance);
  if (slaCompliance == null || Number.isNaN(sla)) return BRANCH_HEALTH.NO_DATA;
  if (sla >= HEALTHY_MIN_SLA_PERCENT) return BRANCH_HEALTH.HEALTHY;
  if (sla >= ATTENTION_MIN_SLA_PERCENT) return BRANCH_HEALTH.ATTENTION;
  return BRANCH_HEALTH.CRITICAL;
}

/** Health label for a branch row ({ totalTickets, slaCompliance }). */
export function getBranchHealth(branch) {
  if (!branch || !branch.totalTickets) return BRANCH_HEALTH.NO_DATA;
  return healthFromSlaCompliance(branch.slaCompliance);
}

export function branchHealthRank(health) {
  return HEALTH_RANK[health] ?? HEALTH_RANK[BRANCH_HEALTH.NO_DATA];
}

export function branchHealthBadgeVariant(health) {
  return HEALTH_BADGE_VARIANT[health] ?? 'medium-muted';
}

export function branchHealthTextClass(health) {
  return HEALTH_TEXT_CLASS[health] ?? 'text-slate-muted';
}

/**
 * Default ranking: health worst first, then lower SLA compliance, then larger open backlog.
 * Branches with no SLA figure sort after those with one.
 */
export function compareBranchesByHealth(a, b) {
  const byHealth = branchHealthRank(a.healthStatus ?? getBranchHealth(a)) - branchHealthRank(b.healthStatus ?? getBranchHealth(b));
  if (byHealth !== 0) return byHealth;

  const slaA = a.slaCompliance ?? Number.POSITIVE_INFINITY;
  const slaB = b.slaCompliance ?? Number.POSITIVE_INFINITY;
  if (slaA !== slaB) return slaA - slaB;

  return (b.activeTickets ?? 0) - (a.activeTickets ?? 0);
}

export const HEALTH_RULE_DESCRIPTION =
  `Based on SLA compliance for the selected period. Healthy: ${HEALTHY_MIN_SLA_PERCENT}% or higher. ` +
  `Attention: ${ATTENTION_MIN_SLA_PERCENT}% to below ${HEALTHY_MIN_SLA_PERCENT}%. ` +
  `Critical: below ${ATTENTION_MIN_SLA_PERCENT}%. No Data: no tickets in the period.`;
