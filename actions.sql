create table issues (
  id bigint generated always as identity primary key,
  table_name text not null,
  rule text not null,
  severity text not null,
  problem_count int not null,
  created_at timestamptz not null default now()
);

create table corrections (
  id bigint generated always as identity primary key,
  table_name text not null,
  row_id bigint not null,
  problem text not null,
  old_item text,
  new_item text,
  old_price numeric,
  old_total numeric,
  new_price numeric,
  new_total numeric,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);

alter table issues enable row level security;
alter table corrections enable row level security;
