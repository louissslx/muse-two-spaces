// Shared deterministic helpers used across cleanup server, privileged, and client.
// Keep in sync with keeper_score() in cleanup/tools/cleanup_tool.py (verified by tests/test_safety.py).

export function keeperScore(display: string, name: string): number {
  let score = display.split("/").length;
  if (/\/workspace\/your_files\//.test(display)) score -= 100;
  else if (/\/workspace\/feed\//.test(display)) score += 100;
  if (/^\d{6,}_[0-9a-f]+\./i.test(name)) score += 10;
  if (display.includes("data/media/")) score += 5;
  return score;
}
