-- A single room that becomes twin with somebody in it is a twin let whole
-- (Dani, 2 Dec 2026).
--
-- D-23A-08 Room B: Zakirova rents it as a Single (RM950). Its room type was
-- changed in Unit setup to one Website sells as twin. The page rebuilt the
-- room's beds as Twin 1 + Twin 2, the save wrote them, and her "Single" bed
-- stayed beside them - three beds, two offered as Vacant with Reserve.
-- (The code no longer lets the page change a saved room's beds.)
--
-- The rule (docs/DATA-MIGRATION.md section 3): a twin room is two beds, sold
-- as one Single only while both are empty; whoever has it as a Single has it
-- whole, and when they go it is two twin beds again. So an occupied single
-- going twin is NOT left until empty any more:
--   its bed becomes Twin 1 (same bed, so every stay on it stays),
--   Twin 2 is added, marked "Sold as single" while a stay on Twin 1 is now
--     or still to come (free_sold_single takes the mark off otherwise),
--   the stays on it are let whole (tenancies / placement_holds .let_whole).
-- Twin -> single still waits until the room is empty.
--
--   sync_room_shapes   the rule above, beside the empty-room one
--   repair             rooms already left with a Single bed AND twin beds:
--                      the twin beds nobody is placed on go, the room is
--                      single again, and sync_room_shapes reshapes it. A room
--                      whose twin bed has somebody is named and left.
--
-- Needs 20261014100000_one_placement.sql (bed_in_use, lock_units) and
-- 20261019100000_let_whole.sql. Safe to run twice. Lovable's SQL editor:
-- the file ends with commit; (try it with rollback; first).
-- Rollback: supabase/rollback/20261202100000_occupied_single_becomes_twin.down.sql

begin;

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tenancies' and column_name = 'let_whole')
     or not exists (select 1 from pg_proc where proname = 'bed_in_use') then
    raise exception 'This needs 20261014100000_one_placement.sql and 20261019100000_let_whole.sql first. Nothing was changed.';
  end if;
end $$;

create or replace function public.sync_room_shapes(p_unit uuid default null)
returns integer
language plpgsql
set search_path = public
as $$
declare v_n integer; v_whole integer;
begin
  perform public.lock_units(case when p_unit is null then (select array_agg(id) from public.units) else array[p_unit] end);
  create temporary table if not exists _reshape (room_id uuid, occ text) on commit drop;
  delete from _reshape;

  -- empty rooms, either way (as before)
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

  -- an occupied single going twin: the twin let whole (2 Dec 2026)
  delete from _reshape;
  insert into _reshape
  select rm.id, 'twin'
    from public.rooms rm
    join public.room_types rt on rt.code = rm.room_type_code
   where (p_unit is null or rm.unit_id = p_unit)
     and lower(rm.letter) <> 'unit'
     and rm.occupancy = 'single'
     and rt.occupancies ? 'twin'
     and (select count(*) from public.beds b where b.room_id = rm.id) = 1;
  get diagnostics v_whole = row_count;

  update public.tenancies t set let_whole = true
    from public.beds b join _reshape r on r.room_id = b.room_id
   where t.bed_id = b.id::text and t.let_whole is distinct from true;
  update public.placement_holds h set let_whole = true
    from public.beds b join _reshape r on r.room_id = b.room_id
   where h.bed_id = b.id and h.let_whole is distinct from true;
  update public.beds b set label = 'Twin 1'
    from _reshape r where r.room_id = b.room_id;
  insert into public.beds (room_id, label, status, hold_for)
  select r.room_id, 'Twin 2', 'held', 'Sold as single' from _reshape r;
  update public.rooms rm set occupancy = 'twin', updated_at = now()
    from _reshape r where r.room_id = rm.id;
  -- the mark only while somebody is on Twin 1 now or still to come
  perform public.free_sold_single(r.room_id) from _reshape r;

  return v_n + v_whole;
end;
$$;

revoke execute on function public.sync_room_shapes(uuid) from public, anon, authenticated;
grant execute on function public.sync_room_shapes(uuid) to service_role;

-- repair: a room with a Single bed and twin beds beside it
do $$
declare v_room record; v_left text[] := '{}';
begin
  for v_room in
    select rm.id, u.unit_no, rm.letter
      from public.rooms rm join public.units u on u.id = rm.unit_id
     where exists (select 1 from public.beds b where b.room_id = rm.id and b.label = 'Single')
       and exists (select 1 from public.beds b where b.room_id = rm.id and b.label in ('Twin 1', 'Twin 2'))
  loop
    if exists (select 1 from public.beds b
                where b.room_id = v_room.id and b.label in ('Twin 1', 'Twin 2') and public.bed_in_use(b.id)) then
      v_left := v_left || format('%s Room %s', v_room.unit_no, v_room.letter);
    else
      delete from public.beds b where b.room_id = v_room.id and b.label in ('Twin 1', 'Twin 2');
      update public.rooms set occupancy = 'single', updated_at = now() where id = v_room.id;
      raise notice 'Repaired %', format('%s Room %s', v_room.unit_no, v_room.letter);
    end if;
  end loop;
  if cardinality(v_left) > 0 then
    raise notice 'Left as it is (somebody is placed on a twin bed - move them first): %', array_to_string(v_left, ', ');
  end if;
end $$;

select public.sync_room_shapes();

-- check: rooms still with a Single bed beside twin beds (expect only the ones named above)
select u.unit_no, rm.letter, string_agg(b.label || ' ' || b.status, ', ' order by b.label) as beds
  from public.rooms rm
  join public.units u on u.id = rm.unit_id
  join public.beds b on b.room_id = rm.id
 where exists (select 1 from public.beds s where s.room_id = rm.id and s.label = 'Single')
   and exists (select 1 from public.beds t where t.room_id = rm.id and t.label in ('Twin 1', 'Twin 2'))
 group by u.unit_no, rm.letter;

commit;

notify pgrst, 'reload schema';
