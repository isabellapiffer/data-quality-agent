create table restaurant_sales (
  id bigint generated always as identity primary key,
  order_id text,
  customer_id text,
  category text,
  item text,
  price numeric,
  quantity numeric,
  order_total numeric,
  order_date date,
  payment_method text
);

-- blocks access through the public API
alter table restaurant_sales enable row level security;
