begin;

create table if not exists public.stillpoint_assessment_limits (
  user_id text primary key,
  attempts timestamptz[] not null default '{}'
);

alter table public.stillpoint_assessment_limits enable row level security;
revoke all on public.stillpoint_assessment_limits from public, anon, authenticated;
grant select, insert, update on public.stillpoint_assessment_limits to service_role;

create or replace function public.stillpoint_reserve_assessment(p_user_id text)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  recent timestamptz[];
  checked_at timestamptz;
begin
  insert into public.stillpoint_assessment_limits (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select attempts into strict recent
    from public.stillpoint_assessment_limits
    where user_id = p_user_id
    for update;

  checked_at := clock_timestamp();
  recent := array(
    select attempt from unnest(recent) as t(attempt)
    where attempt > checked_at - interval '1 hour'
    order by attempt
  );

  if cardinality(recent) >= 5 then
    return greatest(1, ceil(extract(epoch from recent[1] + interval '1 hour' - checked_at))::integer);
  end if;

  update public.stillpoint_assessment_limits
    set attempts = array_append(recent, checked_at)
    where user_id = p_user_id;
  return 0;
end;
$$;

revoke all on function public.stillpoint_reserve_assessment(text) from public, anon, authenticated;
grant execute on function public.stillpoint_reserve_assessment(text) to service_role;

commit;
