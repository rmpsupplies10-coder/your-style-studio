/** Stable placeholder price for demo garments, which have no real price. */
export function fakePrice(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return 59 + (h % 12) * 10;
}
