-- One price for every ATV tour, edited in CALA → ATV Tours: base_price covers
-- the first base_people people and each additional person adds extra_price
-- (MXN). The booking modal, /tours and the checkout use it while `enabled`;
-- switched off, each tour keeps its own price per person (price_per_pax).
create table if not exists site.tour_pricing(
 id smallint primary key default 1 check(id=1),
 enabled boolean not null default true,
 base_price numeric(12,2) not null check(base_price>=0 and base_price<=1000000),
 base_people integer not null check(base_people between 1 and 20),
 extra_price numeric(12,2) not null check(extra_price>=0 and extra_price<=1000000),
 note_es text not null default '' check(length(note_es)<=300),
 note_en text not null default '' check(length(note_en)<=300),
 updated_at timestamptz not null default now()
);
-- As requested: $1,000 for the first two people, $500 for each additional one.
insert into site.tour_pricing(id,base_price,base_people,extra_price) values(1,1000,2,500) on conflict(id) do nothing;
alter table site.tour_pricing enable row level security;
create policy server_only on site.tour_pricing for all to cala_site_app using (true) with check (true);
revoke all on site.tour_pricing from public,anon,authenticated;
grant select,insert,update on site.tour_pricing to cala_site_app;
