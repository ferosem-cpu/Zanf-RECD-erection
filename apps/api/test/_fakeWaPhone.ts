/** Test numbers (+91000000000x) are not real mobiles, so the real normaliser rejects them. This one accepts only them. */
export const fakeNormalise = (raw: string): string | null => {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  return /^000000000\d$/.test(d) ? "+91" + d : null;
};
