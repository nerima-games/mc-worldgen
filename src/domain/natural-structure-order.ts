import type { ChunkAppliablePlan } from './natural-structure-types.js'

const MIN_PLANS_FOR_ORDERING = 2

export const plansInStableOrder = <Plan extends ChunkAppliablePlan>(plans: ReadonlyArray<Plan>): ReadonlyArray<Plan> => {
  if (plans.length < MIN_PLANS_FOR_ORDERING) {
    return plans
  }
  return [...new Map(plans.map((plan) => [plan.id, plan])).values()].sort((left, right) => left.id.localeCompare(right.id))
}
