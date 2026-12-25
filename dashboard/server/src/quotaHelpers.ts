import { z } from "@hatch/space-sdk";

// ---- 额度卡 (quota card, multi-account) ----
// GitHub accounts keep the exact snake_case shape printed by
// ~/workspace/tools/github-quota/github_quota.py --json, so the refresh
// agent can pass the script output through verbatim and a new account is
// just one more entry. Muse quota is checked by the main conversation
// (subscription-status) and written in the same payload. Percentages are
// "used" percentages; alert thresholds are 70/85/95 on the client.
const githubQuotaAccountSchema = z.object({
  login: z.string().min(1).max(80),
  role: z.string().max(40).default(""),
  connector: z.string().max(120).optional(),
  status: z.enum(["ok", "not_connected", "error"]),
  manual_status: z.enum(["locked"]).nullable().optional(),
  minutes_used: z.number().nonnegative().nullable().optional(),
  mac_minutes: z.number().nonnegative().nullable().optional(),
  runs: z.number().int().nonnegative().nullable().optional(),
  runs_success: z.number().int().nonnegative().nullable().optional(),
  runs_failure: z.number().int().nonnegative().nullable().optional(),
  gross_usd: z.number().nonnegative().nullable().optional(),
  net_usd: z.number().nonnegative().nullable().optional(),
  included_minutes: z.number().nonnegative().nullable().optional(),
  included_usd_ref: z.number().positive().nullable().optional(),
  used_pct: z.number().min(0).max(1000).nullable().optional(),
  estimate: z.boolean().optional(),
  source: z.string().max(60).optional(),
  alert_level: z
    .enum(["ok", "warn", "high", "critical", "locked", "unknown"])
    .optional(),
  alert_message: z.string().max(200).optional(),
  message: z.string().max(300).optional(),
  note: z.string().max(300).optional(),
  checked_at: z.string().max(60).optional(),
});

export const quotaSchema = z.object({
  checked_at: z.string().min(1).max(60),
  muse: z
    .object({
      plan_label: z.string().min(1).max(40),
      used_pct: z.number().min(0).max(1000),
      reset_at: z.string().max(60).nullable(),
      invite_reward_used_pct: z.number().min(0).max(1000).nullable(),
      // Invite-reward pool left, in tokens, as reported by
      // subscription-status ("Additional tokens: X% used (Y tokens
      // left)"). The source rounds Y (e.g. 29B), so the client labels
      // it 约. Optional/null on payloads saved before this field
      // existed; the next real quota refresh fills it. Never derived
      // from the percentage and never hardcoded.
      invite_reward_remaining_tokens: z
        .number()
        .nonnegative()
        .nullable()
        .optional(),
      checked_at: z.string().min(1).max(60),
      note: z.string().max(200).default(""),
    })
    .nullable(),
  github: z.object({
    checked_at: z.string().min(1).max(60),
    accounts: z.array(githubQuotaAccountSchema).max(10),
  }),
});

export type Quota = z.infer<typeof quotaSchema>;
