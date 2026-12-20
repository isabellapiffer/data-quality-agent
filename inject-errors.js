import { readFileSync, writeFileSync } from 'node:fs';

const [header, ...lines] = readFileSync('restaurant_sales_data.csv', 'utf8').trim().split(/\r?\n/);
const columns = header.split(',');
const rows = lines.map((line) => Object.fromEntries(line.split(',').map((value, i) => [columns[i], value])));

// seeded random: every run picks the same rows
let seed = 42;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

// only complete rows that were not used yet, so each row gets a single error
const pool = rows.filter((row) => columns.every((c) => row[c] !== ''));
const pick = () => pool.splice(Math.floor(random() * pool.length), 1)[0];

const money = (n) => n.toFixed(1);
const log = ['order_id,error_type,column,before,after'];
function change(row, type, column, value) {
  log.push([row['Order ID'], type, column, row[column], value].join(','));
  row[column] = value;
}
const recalculate = (row) => (row['Order Total'] = money(row.Price * row.Quantity));

// wrong total (the first one is the example: 12 becomes 9)
const example = pool.splice(pool.findIndex((r) => r['Order ID'] === 'ORD_338528'), 1)[0];
for (const row of [example, ...Array.from({ length: 49 }, pick)]) {
  change(row, 'wrong_total', 'Order Total', money(row['Order Total'] - 3 > 0 ? row['Order Total'] - 3 : +row['Order Total'] + 3));
}

// negative (10 rows) or zero (10 rows) quantity
for (let i = 0; i < 20; i++) {
  const row = pick();
  change(row, 'invalid_quantity', 'Quantity', i < 10 ? money(-row.Quantity) : '0.0');
  recalculate(row);
}

// price 100 times higher
for (let i = 0; i < 10; i++) {
  const row = pick();
  change(row, 'absurd_price', 'Price', money(row.Price * 100));
  recalculate(row);
}

// date 8 years ahead
for (let i = 0; i < 10; i++) {
  const row = pick();
  const date = row['Order Date'];
  change(row, 'future_date', 'Order Date', Number(date.slice(0, 4)) + 8 + date.slice(4));
}

// duplicated rows
for (let i = 0; i < 30; i++) {
  const row = pick();
  rows.splice(rows.indexOf(row) + 1, 0, { ...row });
  log.push([row['Order ID'], 'duplicate', 'Order ID', '', ''].join(','));
}

// price 1 above the menu (small errors that the range rule does not catch)
for (let i = 0; i < 20; i++) {
  const row = pick();
  change(row, 'wrong_price', 'Price', money(+row.Price + 1));
  recalculate(row);
}

const csv = [header, ...rows.map((row) => columns.map((c) => row[c]).join(','))];
writeFileSync('restaurant_sales_with_errors.csv', csv.join('\n') + '\n');
writeFileSync('injected_errors.csv', log.join('\n') + '\n');
console.log(`rows: ${rows.length}, errors: ${log.length - 1}`);
