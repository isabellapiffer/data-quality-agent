import { readFile } from 'node:fs/promises';
import { McpServer, acceptedContent, inputRequired } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import pg from 'pg';
import { z } from 'zod';

const readRules = (file) => readFile(new URL(`rules/${file}`, import.meta.url), 'utf8');
const CHECKS = JSON.parse(await readRules('checks.json'));
const TABLES = Object.keys(CHECKS);
const RULES = [...new Set(Object.values(CHECKS).flat().map((check) => check.rule))];

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

function buildQuery({ table, check, column, factors, operator, limit, key_column, expected }) {
  if (check === 'empty') {
    return { sql: `select * from ${table} where ${column} is null` };
  }
  if (check === 'duplicate') {
    return {
      sql: `select ${column}, count(*) as times from ${table} where ${column} is not null group by ${column} having count(*) > 1`,
    };
  }
  if (check === 'wrong_product') {
    return { sql: `select * from ${table} where ${column} <> ${factors[0]} * ${factors[1]}` };
  }
  if (check === 'unexpected_value') {
    return {
      sql: `select t.* from ${table} t
            join jsonb_to_recordset($1::jsonb) as e(key text, value numeric) on t.${key_column} = e.key
            where t.${column} <> e.value`,
      values: [JSON.stringify(expected)],
    };
  }
  return { sql: `select * from ${table} where not (${column} ${operator} $1)`, values: [limit] };
}

async function readMenu() {
  const sections = (await readRules('menu.md')).split(/^## /m).slice(1);
  return sections.flatMap((section) => {
    const category = section.split('\n')[0].trim();
    const lines = [...section.matchAll(/^- (.+): ([\d.]+)\r?$/gm)];
    return lines.map(([, key, value]) => ({ category, key, value: Number(value) }));
  });
}

async function runCheck(table, item, expected) {
  const { sql, values } = buildQuery({ table, expected, ...item });
  const { rows } = await pool.query(
    `with problems as (${sql})
     select (select count(*) from problems)::int as total,
            (select json_agg(e) from (select * from problems limit 20) e) as examples`,
    values,
  );
  return rows[0];
}

const joinMenu = (table) => `from ${table} t join jsonb_to_recordset($1::jsonb) as e(key text, value numeric) on t.item = e.key`;
const FIXES = {
  wrong_total: {
    label: 'O total dessas vendas não bate com o preço vezes a quantidade.',
    how: 'Vou fazer a correção multiplicando o preço pela quantidade e colocando o resultado como total.',
    sql: (table) => `select id, item as new_item, price as new_price, price * quantity as new_total
      from ${table} where order_total <> price * quantity`,
  },
  wrong_price: {
    label: 'O preço dessas vendas está diferente do cardápio.',
    how: 'Vou trocar pelo preço do cardápio e recalcular o total.',
    usesMenu: true,
    sql: (table) => `select t.id, t.item as new_item, e.value as new_price, coalesce(e.value * t.quantity, t.order_total) as new_total
      ${joinMenu(table)} where t.price <> e.value`,
  },
  empty_price: {
    label: 'Essas vendas estão sem preço.',
    how: 'Vou dividir o total pela quantidade e colocar o resultado como preço.',
    sql: (table) => `select id, item as new_item, round(order_total / quantity, 2) as new_price, order_total as new_total
      from ${table} where price is null and order_total is not null and quantity > 0`,
  },
  empty_item: {
    label: 'Essas vendas estão sem o nome do item.',
    how: 'Vou preencher com o único item do cardápio que tem essa categoria e esse preço.',
    usesMenu: true,
    sql: (table) => `select t.id, min(e.key) as new_item, t.price as new_price, t.order_total as new_total
      from ${table} t join jsonb_to_recordset($1::jsonb) as e(category text, key text, value numeric)
        on e.category = t.category and e.value = coalesce(t.price, t.order_total / nullif(t.quantity, 0))
      where t.item is null
      group by t.id, t.price, t.order_total
      having count(*) = 1`,
  },
};

const extraCopies = (table) => `select id from (
  select id, row_number() over (partition by to_jsonb(t) - 'id' order by id) as copy from ${table} t
) numbered where copy > 1`;

async function removeCopies(table, ctx) {
  const { rows } = await pool.query(
    `select order_id, item, quantity, price, order_total from ${table} where id in (${extraCopies(table)}) order by id`,
  );
  if (rows.length === 0) return reply('Nada a corrigir.');

  const show = (value) => (value === null ? 'vazio' : Number(value).toLocaleString('pt-BR'));
  const examples = rows.slice(0, 3);
  const message = [
    'Esses pedidos estão repetidos, com duas linhas idênticas. Vou fazer a correção mantendo uma linha e apagando a cópia.',
    '',
    `Veja ${examples.length} das ${rows.length} cópias:`,
    ...examples.map((row) => `• Pedido ${row.order_id}: ${row.item ?? 'item vazio'}, quantidade ${show(row.quantity)}, preço ${show(row.price)}, total ${show(row.order_total)}`),
    '',
    `Posso apagar as ${rows.length} cópias?`,
  ].join('\n');
  const refusal = askApproval(ctx, message);
  if (refusal) return refusal;

  const result = await pool.query(
    `with deleted as (delete from ${table} where id in (${extraCopies(table)}) returning *)
     insert into corrections (table_name, row_id, problem, old_data)
     select '${table}', id, 'duplicate_order', to_jsonb(deleted) from deleted`,
  );
  return reply(`${result.rowCount} cópias apagadas.`);
}

async function fillPayment(table, ctx) {
  const { rows } = await pool.query(
    `select order_id, item, order_total, count(*) over()::int as total from ${table} where payment_method is null order by id limit 3`,
  );
  if (rows.length === 0) return reply('Nada a corrigir.');

  const total = rows[0].total.toLocaleString('pt-BR');
  const show = (value) => (value === null ? 'vazio' : Number(value).toLocaleString('pt-BR'));
  const message = [
    'Essas vendas estão sem a forma de pagamento. Não dá para saber qual foi, então vou fazer a correção preenchendo com "Not informed".',
    '',
    `Veja ${rows.length} das ${total} vendas:`,
    ...rows.map((row) => `• Pedido ${row.order_id}: ${row.item ?? 'item vazio'}, total ${show(row.order_total)}`),
    '',
    `Posso preencher as ${total} vendas?`,
  ].join('\n');
  const refusal = askApproval(ctx, message);
  if (refusal) return refusal;

  const result = await pool.query(
    `with changed as (update ${table} set payment_method = 'Not informed' where payment_method is null returning id)
     insert into corrections (table_name, row_id, problem, old_data, new_data)
     select '${table}', id, 'empty_payment', '{"payment_method": null}', '{"payment_method": "Not informed"}' from changed`,
  );
  return reply(`${result.rowCount} linhas corrigidas.`);
}

function describeChange(row) {
  const fields = [['item', row.item, row.new_item], ['preço', row.price, row.new_price], ['total', row.order_total, row.new_total]];
  const show = (value) => (value === null ? 'vazio' : Number.isNaN(Number(value)) ? value : Number(value).toLocaleString('pt-BR'));
  const changed = fields.filter(([, before, after]) => show(before) !== show(after));
  return [
    `• Pedido ${row.order_id}: ${row.category}, quantidade ${show(row.quantity)}, preço ${show(row.price)}, total ${show(row.order_total)}`,
    `   Vai mudar: ${changed.map(([name, before, after]) => `${name} de ${show(before)} para ${show(after)}`).join(' e ')}`,
  ].join('\n');
}

const reply = (text) => ({ content: [{ type: 'text', text }] });

function askApproval(ctx, message) {
  const schema = z.object({ confirm: z.boolean().meta({ title: 'Sim, pode gravar' }) });
  if (!ctx.mcpReq.inputResponses?.confirm) {
    return inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: schema }) } });
  }
  const answer = acceptedContent(ctx.mcpReq.inputResponses, 'confirm', schema);
  return answer?.confirm === true ? null : reply('Não aprovado. Nada foi gravado.');
}

const FIELDS = { item: 'item', price: 'preço', quantity: 'quantidade', order_total: 'total', order_date: 'data', payment_method: 'forma de pagamento' };
const NUMERIC_FIELDS = ['price', 'quantity', 'order_total'];

function isValid(field, value) {
  if (field === 'price') return Number(value) > 0 && Number(value) < 100;
  if (NUMERIC_FIELDS.includes(field)) return Number.isFinite(Number(value)) && Number(value) > 0;
  if (field === 'order_date') {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
  }
  return true;
}

serveStdio(() => {
  const server = new McpServer({ name: 'data-quality-agent', version: '1.0.0' });

  server.registerTool(
    'get_rules',
    {
      description: 'Returns the data quality rules and the restaurant menu. Call it before checking data.',
      annotations: { readOnlyHint: true },
    },
    async () => {
      const texts = await Promise.all(['quality-rules.md', 'menu.md'].map(readRules));
      return { content: [{ type: 'text', text: texts.join('\n') }] };
    },
  );

  server.registerTool(
    'describe_table',
    {
      description: 'Lists the column names and types of a table. Call it before check_table.',
      inputSchema: z.object({ table: z.enum(TABLES) }),
      annotations: { readOnlyHint: true },
    },
    async ({ table }) => {
      const { rows } = await pool.query(
        `select column_name, data_type from information_schema.columns
         where table_schema = 'public' and table_name = $1
         order by ordinal_position`,
        [table],
      );
      return { content: [{ type: 'text', text: JSON.stringify(rows) }] };
    },
  );

  server.registerTool(
    'check_table',
    {
      description: 'Runs every data quality check of a table and counts how many found problems. Each result names the rule it belongs to.',
      inputSchema: z.object({ table: z.enum(TABLES) }),
      annotations: { readOnlyHint: true },
    },
    async ({ table }) => {
      const expected = await readMenu();
      const results = [];
      for (const item of CHECKS[table]) {
        results.push({ ...item, ...(await runCheck(table, item, expected)) });
      }
      const summary = {
        checks: results.length,
        with_problems: results.filter((result) => result.total > 0).length,
        results,
      };
      return { content: [{ type: 'text', text: JSON.stringify(summary) }] };
    },
  );

  server.registerTool(
    'fix_data',
    {
      description: 'Fixes one kind of problem in a table, after the person approves. duplicate_order deletes the extra identical copy of repeated orders. empty_payment fills an empty payment method with "Not informed". Keeps the old values in the corrections table.',
      inputSchema: z.object({ table: z.enum(TABLES), problem: z.enum([...Object.keys(FIXES), 'duplicate_order', 'empty_payment']) }),
      annotations: { destructiveHint: true },
    },
    async ({ table, problem }, ctx) => {
      if (problem === 'duplicate_order') return removeCopies(table, ctx);
      if (problem === 'empty_payment') return fillPayment(table, ctx);
      const { label, how, usesMenu, sql } = FIXES[problem];
      const values = usesMenu ? [JSON.stringify(await readMenu())] : [];
      const { rows } = await pool.query(`select count(*)::int as total from (${sql(table)}) c`, values);
      const { total } = rows[0];
      if (total === 0) return reply('Nada a corrigir.');

      const { rows: examples } = await pool.query(
        `select t.order_id, t.category, t.quantity, t.item, t.price, t.order_total, c.new_item, c.new_price, c.new_total
         from ${table} t join (${sql(table)}) c on c.id = t.id order by t.id limit 3`,
        values,
      );
      const message = [
        `${label} ${how}`,
        '',
        `Veja ${examples.length} das ${total.toLocaleString('pt-BR')} vendas:`,
        ...examples.map(describeChange),
        '',
        `Posso corrigir as ${total.toLocaleString('pt-BR')} vendas?`,
      ].join('\n');
      const refusal = askApproval(ctx, message);
      if (refusal) return refusal;

      const result = await pool.query(
        `with changes as (${sql(table)}),
         history as (
           insert into corrections (table_name, row_id, problem, old_item, old_price, old_total, new_item, new_price, new_total)
           select '${table}', t.id, '${problem}', t.item, t.price, t.order_total, c.new_item, c.new_price, c.new_total
           from ${table} t join changes c on c.id = t.id
         )
         update ${table} t set item = c.new_item, price = c.new_price, order_total = c.new_total from changes c where t.id = c.id`,
        values,
      );
      return reply(`${result.rowCount} linhas corrigidas.`);
    },
  );

  server.registerTool(
    'register_issue',
    {
      description: 'Records a data quality issue for one rule, after the person approves. The server counts the problems itself.',
      inputSchema: z.object({ table: z.enum(TABLES), rule: z.enum(RULES) }),
      annotations: { destructiveHint: false },
    },
    async ({ table, rule }, ctx) => {
      const expected = await readMenu();
      let count = 0;
      for (const item of CHECKS[table].filter((check) => check.rule === rule)) {
        count += (await runCheck(table, item, expected)).total;
      }
      if (count === 0) return reply('Nenhum problema para registrar.');

      const rules = await readRules('quality-rules.md');
      const severity = rules.match(new RegExp(`## ${rule}\\r?\\n[\\s\\S]*?- Gravidade: (\\p{L}+)`, 'u'))[1];

      const refusal = askApproval(ctx, [
        'Posso registrar esta ocorrência?',
        '',
        `Regra: ${rule}`,
        `Gravidade: ${severity}`,
        `Problemas encontrados: ${count.toLocaleString('pt-BR')}`,
      ].join('\n'));
      if (refusal) return refusal;

      await pool.query('insert into issues (table_name, rule, severity, problem_count) values ($1, $2, $3, $4)', [table, rule, severity, count]);
      return reply('Ocorrência registrada.');
    },
  );

  server.registerTool(
    'edit_row',
    {
      description: 'Changes one field of one sale, after the person approves. Use only a value the person gave: never guess or invent it. Dates are DD/MM/YYYY and decimals use a dot.',
      inputSchema: z.object({ table: z.enum(TABLES), order_id: z.string(), field: z.enum(Object.keys(FIELDS)), value: z.string().min(1) }),
      annotations: { destructiveHint: true },
    },
    async ({ table, order_id, field, value: typed }, ctx) => {
      const value = field === 'order_date' ? typed.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1') : typed;
      const show = (name, raw) => (raw === null ? 'vazio' : name === 'order_date' ? raw.split('-').reverse().join('/') : raw);
      if (!isValid(field, value)) return reply(`Valor inválido para ${FIELDS[field]}: ${value}`);

      const { rows } = await pool.query(`select *, order_date::text as order_date from ${table} where order_id = $1`, [order_id]);
      if (rows.length === 0) return reply('Pedido não encontrado.');
      if (rows.length > 1) return reply('Esse pedido está repetido; registre uma ocorrência em vez de alterar.');

      const before = rows[0];
      const changes = { [field]: value };
      const { price, quantity } = { ...before, ...changes };
      if ((field === 'price' || field === 'quantity') && price !== null && quantity !== null) {
        changes.order_total = String(Math.round(price * quantity * 100) / 100);
      }

      const message = [
        `Posso alterar o pedido ${order_id}?`,
        `Item: ${before.item ?? 'vazio'}`,
        '',
        ...Object.entries(changes)
          .filter(([name, after]) => name === field || Number(before[name]) !== Number(after))
          .map(([name, after]) => `Vai mudar: ${FIELDS[name]} de ${show(name, before[name])} para ${show(name, after)}`),
      ].join('\n');
      const refusal = askApproval(ctx, message);
      if (refusal) return refusal;

      const assignments = Object.keys(changes).map((name, index) => `${name} = $${index + 5}`).join(', ');
      await pool.query(
        `with history as (
           insert into corrections (table_name, row_id, problem, old_data, new_data) values ($1, $2, 'manual', $3, $4)
         )
         update ${table} set ${assignments} where id = $2`,
        [table, before.id, JSON.stringify(before), JSON.stringify(changes), ...Object.values(changes)],
      );
      return reply('Venda alterada.');
    },
  );

  return server;
});
