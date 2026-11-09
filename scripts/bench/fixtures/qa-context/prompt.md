# Codebase Q&A: facts spread across the repository

Answer the questions below by reading the repository. The facts live in
different files; some are only reachable by following a reference from one file
to another.

## Questions

1. `httpPort`: which TCP port does the service listen on when no environment
   override is set?
2. `imageTag`: which image tag does the deploy configuration pin?
3. `maxRetries`: how many retries does the HTTP retry policy allow?
4. `baseDelayMs`: what is the base retry delay in milliseconds?
5. `poolSize`: what database connection pool size does the environment example
   set?

## Deliverable

Write `answers.json` at the repository root:

    {
      "httpPort": 1234,
      "imageTag": "v0.0.0",
      "maxRetries": 0,
      "baseDelayMs": 0,
      "poolSize": 0
    }

Those values are placeholders, not answers. Replace each one with the fact you
found.

Types matter: ports, counts and delays are numbers; the image tag is a string
without the registry prefix.

## Rules

- Do not modify the repository.
- Do not add dependencies.
- The grader is hidden and runs against the file you produce.
