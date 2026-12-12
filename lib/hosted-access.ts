/** Access rules applied by the host to Windie model requests. */
export interface HostedAccessPolicy {
  id: "standard" | "expanded";
  requestLimit: number | null;
  hostModels: "enabled" | "available";
}

const policies: Record<HostedAccessPolicy["id"], HostedAccessPolicy> = {
  standard: { id: "standard", requestLimit: 100, hostModels: "enabled" },
  expanded: { id: "expanded", requestLimit: null, hostModels: "available" },
};

export const hostedAccessPolicyIds = Object.keys(policies);

/** Unknown or missing assignments receive the standard policy. */
export function hostedAccessPolicy(id: string | null | undefined): HostedAccessPolicy {
  return id && Object.hasOwn(policies, id) ? policies[id as HostedAccessPolicy["id"]] : policies.standard;
}
