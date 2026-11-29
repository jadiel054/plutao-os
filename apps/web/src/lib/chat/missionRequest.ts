export function isExplicitMissionRequest(userText: string): boolean {
  if (!userText) return false;
  const t = userText.toLowerCase();
  return /\b(miss[aã]o|execut[aa]|implement[aa]|cockpit)\b/i.test(t);
}
