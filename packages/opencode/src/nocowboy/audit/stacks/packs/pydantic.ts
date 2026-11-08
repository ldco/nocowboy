/**
 * Pydantic StackPack.
 *
 * Pydantic is the validation boundary of a Python service. The pack proves the
 * three configuration defects a text audit can prove: an `extra="allow"` model
 * that accepts unknown fields, a v1 validator decorator that v2 renamed, and
 * the v1 `orm_mode` flag that v2 replaced with `from_attributes`. Field-level
 * constraints and serialization stay in the semantic recipe.
 */

import { matchRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { isPython } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "Pydantic documentation: model config, field validators, ORM mode"

const EXTRA_ALLOW = /extra\s*=\s*["']allow["']|\bExtra\.allow\b/g
const DEPRECATED_VALIDATOR = /@\s*(?:validator|root_validator)\s*\(/g
const ORM_MODE_V1 = /^[ \t]*orm_mode\s*=\s*True\s*$/gm

function extraAllow(source: string): StackRuleMatch[] {
  return matchRegex(source, EXTRA_ALLOW)
}

function deprecatedValidator(source: string): StackRuleMatch[] {
  return matchRegex(source, DEPRECATED_VALIDATOR)
}

function ormModeV1(source: string): StackRuleMatch[] {
  return matchRegex(source, ORM_MODE_V1)
}

const RULES: StackRule[] = [
  {
    id: "extra-allow",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "pydantic model configuration",
    message: "A Pydantic model accepts unknown fields with `extra=\"allow\"`",
    match: whenPath(isPython, (file) => extraAllow(file.source)),
    examples: {
      path: "app/schemas.py",
      bad: ["from pydantic import BaseModel, ConfigDict", "", "class UserIn(BaseModel):", '    model_config = ConfigDict(extra="allow")', "    name: str", ""].join("\n"),
      good: ["from pydantic import BaseModel, ConfigDict", "", "class UserIn(BaseModel):", '    model_config = ConfigDict(extra="forbid")', "    name: str", ""].join("\n"),
    },
    rationale:
      "Accepting unknown fields silently turns a typo or an injected field into model state, and the object is often written straight to the database.",
    fix: "Forbid extra fields on input models so an unexpected key fails validation.",
    source: SOURCE,
  },
  {
    id: "deprecated-validator",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "pydantic v1 field validators",
    message: "A v1 `@validator`/`@root_validator` decorator is used under Pydantic v2",
    match: whenPath(isPython, (file) => deprecatedValidator(file.source)),
    examples: {
      path: "app/schemas.py",
      bad: ["from pydantic import BaseModel, validator", "", "class UserIn(BaseModel):", "    name: str", "", '    @validator("name")', "    def strip_name(cls, value: str) -> str:", "        return value.strip()", ""].join("\n"),
      good: ["from pydantic import BaseModel, field_validator", "", "class UserIn(BaseModel):", "    name: str", "", '    @field_validator("name")', "    @classmethod", "    def strip_name(cls, value: str) -> str:", "        return value.strip()", ""].join("\n"),
    },
    rationale:
      "Pydantic v2 removed the v1 validator decorators; they still run through the v1 shim but miss v2 features and will stop loading when the shim is dropped.",
    fix: "Replace `@validator` with `@field_validator` and `@root_validator` with `@model_validator`.",
    source: SOURCE,
  },
  {
    id: "orm-mode-v1",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "pydantic v1 ORM configuration",
    message: "A Pydantic model uses the v1 `orm_mode` flag",
    match: whenPath(isPython, (file) => ormModeV1(file.source)),
    examples: {
      path: "app/schemas.py",
      bad: ["from pydantic import BaseModel", "", "class UserOut(BaseModel):", "    id: int", "", "    class Config:", "        orm_mode = True", ""].join("\n"),
      good: ["from pydantic import BaseModel, ConfigDict", "", "class UserOut(BaseModel):", '    model_config = ConfigDict(from_attributes=True)', "    id: int", ""].join("\n"),
    },
    rationale:
      "`orm_mode` is a Pydantic v1 name; under v2 it is ignored, so validating an ORM object fails with a type error at the serialization boundary.",
    fix: "Use `model_config = ConfigDict(from_attributes=True)`.",
    source: SOURCE,
  },
]

export const PYDANTIC_PACK: StackPack = {
  id: "pydantic",
  title: "Pydantic",
  language: "python",
  frameworks: ["pydantic"],
  priority: "P1",
  kind: "library",
  detection: { dependencies: ["pydantic"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "input models that accept unknown fields or skip constraints on security-relevant values",
      "serialization: an ORM object returned without a response model",
      "validator coverage: a field that is parsed but never validated against its domain rule",
    ],
    idioms: [
      "`extra=\"forbid\"` is the safe default for request bodies",
      "`field_validator` and `model_validator` are the v2 extension points",
      "`from_attributes=True` is how an ORM object becomes a response model",
    ],
    contextRecipe: [
      "the request and response models of the route",
      "the validator methods on those models",
      "the ORM model they serialize",
    ],
  },
  corpus: {
    clean: [
      {
        id: "v2-model-clean",
        files: [
          {
            path: "app/schemas.py",
            source: [
              "from pydantic import BaseModel, ConfigDict, field_validator",
              "",
              "class UserIn(BaseModel):",
              '    model_config = ConfigDict(extra="forbid")',
              "    name: str",
              "",
              '    @field_validator("name")',
              "    @classmethod",
              "    def strip_name(cls, value: str) -> str:",
              "        return value.strip()",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "extra-allow",
        files: [
          {
            path: "app/schemas.py",
            source: ["from pydantic import BaseModel, ConfigDict", "", "class UserIn(BaseModel):", '    model_config = ConfigDict(extra="allow")', "    name: str", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "extra-allow", path: "app/schemas.py" }],
      },
      {
        id: "deprecated-validator",
        files: [
          {
            path: "app/schemas.py",
            source: ["from pydantic import BaseModel, validator", "", "class UserIn(BaseModel):", "    name: str", "", '    @validator("name")', "    def strip_name(cls, value: str) -> str:", "        return value.strip()", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "deprecated-validator", path: "app/schemas.py" }],
      },
      {
        id: "orm-mode-v1",
        files: [
          {
            path: "app/schemas.py",
            source: ["from pydantic import BaseModel", "", "class UserOut(BaseModel):", "    id: int", "", "    class Config:", "        orm_mode = True", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "orm-mode-v1", path: "app/schemas.py" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
