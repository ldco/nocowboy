/**
 * Whether a source file declares itself machine-generated.
 *
 * Kept out of `capability.ts` so the extension matrix stays under the size limit;
 * the rule itself is unchanged. Machine-written files are not hand-written code:
 * counting their size would drown the metric that guards maintained files.
 */
/**
 * Whether a source file declares itself machine-generated.
 *
 * Size and complexity are properties of code a person maintains; a generated
 * snapshot (71726 lines in `packages/core/src/models-snapshot.js`) is neither a
 * defect nor a refactor target, and measuring it would drown the metric that
 * exists to stop hand-written files from growing. The declaration is read from
 * the file head, so the rule follows the file instead of a hand-kept path list.
 */
export function declaresGeneratedSource(source: string): boolean {
  const head = source.slice(0, 400)
  return /@generated|auto-generated|do not edit/i.test(head)
}
