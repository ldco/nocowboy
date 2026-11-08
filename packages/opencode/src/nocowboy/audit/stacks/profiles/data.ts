/**
 * Data / ML profile — explicit scaffold.
 *
 * A data pipeline needs provenance, PII classification, model supply chain,
 * prompt-injection review and eval/drift gates. The audit has no dataset or
 * model reader, so the profile reports `unchecked` when detected.
 *
 * Pure: no filesystem.
 */

import { baseName, extensionOf } from "../../contract/domain/source"
import { declaresAny } from "./manifest"
import type { ProfileDefinition } from "./types"

const DATA_DEPENDENCIES = [
  "pandas",
  "polars",
  "dask",
  "torch",
  "tensorflow",
  "scikit-learn",
  "xgboost",
  "transformers",
  "mlflow",
] as const
const DATA_BASENAMES = ["dvc.yaml", "dvc.lock", "MLproject"] as const
const DATA_EXTENSIONS = ["ipynb", "parquet", "arrow", "tfrecord"] as const

export const DATA_PROFILE: ProfileDefinition = {
  id: "data",
  title: "Data / ML",
  instantiates: "R as reproducible data lineage; S as PII and model supply chain",
  implemented: false,
  scaffoldReason:
    "scaffold: no dataset/model adapter yet; intended checks are provenance, PII classification, model supply chain, prompt injection, eval and drift",
  checks: [],
  detect(files) {
    const evidence: string[] = []
    const dependencies = declaresAny(files, DATA_DEPENDENCIES)
    if (dependencies.length > 0) evidence.push(`data dependency: ${dependencies.join(", ")}`)
    const artefacts = files
      .filter((file) => (DATA_EXTENSIONS as readonly string[]).includes(extensionOf(file.path)))
      .map((file) => file.path)
    if (artefacts.length > 0) evidence.push(`data artefact: ${artefacts.slice(0, 3).join(", ")}`)
    const configs = files
      .map((file) => baseName(file.path))
      .filter((name) => (DATA_BASENAMES as readonly string[]).includes(name))
    if (configs.length > 0) evidence.push(`pipeline config: ${configs.join(", ")}`)
    return { detected: evidence.length > 0, evidence }
  },
  scan() {
    return { findings: [], files: 0, ranChecks: [] }
  },
}
