export function read(value: string | null, fallback: string): string {
  return value ?? fallback
}
