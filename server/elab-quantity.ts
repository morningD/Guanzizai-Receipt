/** 仅在发票数量栏包含唯一的正整数时采用；其他情况要求人工确认。 */
export function invoiceQuantity(text: string): number | undefined {
  const matches = [...text.matchAll(/数\s*量\s*\n\s*(\d{1,5})(?=\s|$)/g)].map((match) => Number(match[1])).filter((n) => n > 0);
  const paired = [...text.matchAll(/数\s*量\s*\n\s*单\s*价\s*\n\s*(\d{1,5})\s+\d+(?:\.\d+)?/g)].map((match) => Number(match[1])).filter((n) => n > 0);
  const candidates = [...matches, ...paired];
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function elabUnitPrice(amount: number, quantity: number): string | undefined {
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(quantity) || quantity <= 0) return undefined;
  const cents = Math.round(amount * 100);
  return cents % quantity === 0 ? (cents / quantity / 100).toFixed(2) : undefined;
}
