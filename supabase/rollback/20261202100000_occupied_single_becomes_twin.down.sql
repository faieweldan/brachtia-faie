-- Undo 20261202100000: sync_room_shapes as in 20261014100000_one_placement.sql
-- (an occupied room is left until empty). The beds already reshaped and the
-- stays marked let whole are kept: they are right either way.

begin;

create or replace function public.sync_room_shapes(p_unit uuid default null)
returns integer
language plpgsql
set search_path = public
as $$
declare v_n integer;
begin
  perform public.lock_units(case when p_unit is null then (select array_agg(id) from public.units) else array[p_unit] end);
  create temporary table if not exists _reshape (room_id uuid, occ text) on commit drop;
  delete from _reshape;

  insert into _reshape
  select rm.id, case when rt.occupancies ? 'twin' then 'twin' else 'single' end
    from public.rooms rm
    join public.room_types rt on rt.code = rm.room_type_code
   where (p_unit is null or rm.unit_id = p_unit)
     and lower(rm.letter) <> 'unit'
     and rm.occupancy <> case when rt.occupancies ? 'twin' then 'twin' else 'single' end
     and not exists (select 1 from public.beds b where b.room_id = rm.id and public.bed_in_use(b.id));
  get diagnostics v_n = row_count;

  -- single -> twin: the bed becomes Twin 1, and Twin 2 is added
  update public.beds b set label = 'Twin 1'
    from _reshape r where r.room_id = b.room_id and r.occ = 'twin';
  insert into public.beds (room_id, label, status)
  select r.room_id, 'Twin 2', 'vacant' from _reshape r
   where r.occ = 'twin' and (select count(*) from public.beds b where b.room_id = r.room_id) < 2;

  -- twin -> single: one bed is kept as Single
  delete from public.beds b
   using _reshape r
   where r.room_id = b.room_id and r.occ = 'single'
     and b.id <> (select b2.id from public.beds b2 where b2.room_id = r.room_id order by b2.label limit 1);
  update public.beds b set label = 'Single'
    from _reshape r where r.room_id = b.room_id and r.occ = 'single';

  update public.rooms rm set occupancy = r.occ, updated_at = now()
    from _reshape r where r.room_id = rm.id;

  return v_n;
end;
$$;

revoke execute on function public.sync_room_shapes(uuid) from public, anon, authenticated;
grant execute on function public.sync_room_shapes(uuid) to service_role;

commit;
