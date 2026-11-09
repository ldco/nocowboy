/** ProjectProfile and the domain × stack routing matrix. */

export {
  AUDIT_DOMAINS,
  DOMAIN_REGISTRY,
  domainsForPath,
  renderDomainPrompt,
  type AuditDomain,
  type AuditDomainId,
} from "./domains"
export {
  buildProjectProfile,
  moduleRootFor,
  profileRequirementInputs,
  projectProfileHash,
  type BuildProjectProfileInput,
  type ProjectInfra,
  type ProjectModule,
  type ProjectProfile,
} from "./profile"
export {
  cellId,
  missingCells,
  renderRoutingMatrix,
  routeAudit,
  type RouteOptions,
  type RoutingCell,
} from "./matrix"
