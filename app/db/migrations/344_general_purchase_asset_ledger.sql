-- 344 (applied live 2026-12-12): general_purchase.asset_ledger_id.
-- A general purchase that is a capital asset names its asset ledger; the
-- ledger view shows it there as a debit. GP id 26 (old dobby machine from
-- BMPT, 26,067, set off against JB/26-27/0018) -> PLANT & MACHINERY.
ALTER TABLE public.general_purchase ADD COLUMN IF NOT EXISTS asset_ledger_id bigint REFERENCES public.ledger(id);
