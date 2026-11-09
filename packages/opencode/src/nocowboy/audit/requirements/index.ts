/** RequirementsContext public surface. */

export {
  buildRequirementsContext,
  requirementsForZone,
  requirementsHash,
  renderRequirementsContext,
  renderRequirementsForZone,
  REQUIREMENTS_SECTION,
  subsystemOf,
  type BuildRequirementsContextOptions,
} from "./context"
export { extractRequirements, slugify, type ExtractRequirementsInput, type ExtractRequirementsResult } from "./extract"
export { mapRequirements, moduleFor, requirementAppliesTo, moduleFor as requirementModuleFor } from "./map"
export {
  REQUIREMENT_SOURCES,
  type Requirement,
  type RequirementCoverageEntry,
  type RequirementMappingInput,
  type RequirementModule,
  type RequirementRef,
  type RequirementSource,
  type RequirementStatus,
  type RequirementsContext,
  type RequirementsCoverage,
} from "./types"
