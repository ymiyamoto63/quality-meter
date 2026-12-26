export function quantityError(quantity: number, stock: number): string | undefined {
  if (quantity <= 0) return '1以上を入力してください';
  return quantity > stock ? '在庫が足りません' : undefined;
}
