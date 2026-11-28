-- 0010_achievement_wording.sql  (PREPARED - NOT APPLIED. Production write: requires separate approval.)
-- Brings two achievement records in line with the approved public page, which is the source of truth.
-- Each update only applies if the stored text is still the old text, so it cannot overwrite a later edit.
-- Run inside one transaction; the final check fails the whole script if either row was changed by someone else.

begin;

update public.achievements
set detail = 'Full OPEX/CAPEX accountability across 90 company-run retail stations — 20 million litres per month, board-level financial reporting.'
where id = 'a1000000-0000-4000-8000-000000000001'
  and detail = 'Full OPEX/CAPEX accountability across a 90-station company-owned, company-operated network — 20 million litres per month, board-level financial reporting.';

update public.achievements
set metric_label = '500 KL Annual'
where id = 'a2000000-0000-4000-8000-000000000007'
  and metric_label = '500 KL';

do $$
begin
  if (select count(*) from public.achievements
      where (id = 'a1000000-0000-4000-8000-000000000001' and detail like 'Full OPEX/CAPEX accountability across 90 company-run%')
         or (id = 'a2000000-0000-4000-8000-000000000007' and metric_label = '500 KL Annual')) <> 2 then
    raise exception 'achievement wording check failed; nothing was changed';
  end if;
end $$;

commit;
