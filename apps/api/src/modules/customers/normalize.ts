// Normalização de e-mail: NFKC + lowercase (+trim defensivo).
export function normalizeEmail(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().trim();
}
