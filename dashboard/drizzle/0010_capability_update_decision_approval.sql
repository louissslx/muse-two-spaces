ALTER TABLE capability_update_requests ADD decision_approved_at integer;
--> statement-breakpoint
ALTER TABLE capability_update_requests ADD approved_decision_reason text;
--> statement-breakpoint
ALTER TABLE capability_update_requests ADD decision_reason text;
--> statement-breakpoint
-- Repair rows already stuck in the approval loop (2026-12-25 实测:
-- example-design-skill 第一次停 needs_decision，你点「继续更新」后新请求
-- 又被同一个系统执行风险检查拦下、又停回 needs_decision)。A
-- needs_decision row that repeats an earlier system-blocked
-- needs_decision for the same item means the user already approved
-- continuing and hit the same block again: close it as failed with a
-- plain-language summary instead of asking for the same approval again.
UPDATE capability_update_requests
SET status = 'failed',
    decision_approved_at = requested_at,
    approved_decision_reason = 'system_blocked',
    decision_reason = 'system_blocked',
    result_summary = '你已拍板继续，这次仍被同一个系统执行风险检查拦住，不再反复让你点「继续更新」。旧版原样没动、还能照常用，先放着；等新版再变，或Muse在聊天里找到别的办法，再处理。后台记录：' || COALESCE(result_summary, '') || '（以上是后台原记录；结论就是不用再点。）'
WHERE status = 'needs_decision'
  AND (
    result_summary LIKE '%执行风险%'
    OR result_summary LIKE '%风险检查%'
    OR result_summary LIKE '%系统%拦截%'
  )
  AND EXISTS (
    SELECT 1
    FROM capability_update_requests AS earlier
    WHERE earlier.ref_key = capability_update_requests.ref_key
      AND earlier.id < capability_update_requests.id
      AND earlier.status = 'needs_decision'
      AND (
        earlier.result_summary LIKE '%执行风险%'
        OR earlier.result_summary LIKE '%风险检查%'
        OR earlier.result_summary LIKE '%系统%拦截%'
      )
  );
