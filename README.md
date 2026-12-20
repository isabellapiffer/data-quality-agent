<div align="center">

# data-quality-agent

Agente que confere a qualidade dos dados de vendas de um restaurante. Ele verifica o banco, mostra os problemas do mais grave para o menos grave e sugere a correção quando há resposta certa. **Nada é gravado sem a sua aprovação.**

![Node.js](https://img.shields.io/badge/Node.js-339933?logo=nodedotjs&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-000000?logo=modelcontextprotocol&logoColor=white)
![Gemini](https://img.shields.io/badge/Gemini-8E75B2?logo=googlegemini&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)

</div>

## Como funciona

```
você -> agent.js <-> Gemini (escolhe a ferramenta)
           |
          MCP
           |
        server.js (executa) -> PostgreSQL
```

- **Servidor MCP** (`server.js`): oferece as ferramentas que leem e alteram o banco. MCP (Model Context Protocol) é um padrão para dar ferramentas a uma IA.
- **Agente** (`agent.js`): envia o pedido ao Gemini, executa as ferramentas que ele escolhe, devolve o resultado e repete até ter a resposta.
- **Human-in-the-loop:** quem pede a aprovação é o servidor, então ela não depende de o modelo obedecer.

| Ferramenta | O que faz |
|---|---|
| `get_rules` | lê as regras de qualidade e o cardápio |
| `describe_table` | lista as colunas da tabela |
| `check_table` | roda 12 verificações |
| `fix_data` | corrige o que tem resposta certa |
| `register_issue` | registra uma ocorrência |
| `edit_row` | altera um campo de uma venda, com o valor informado pela pessoa |

## O que é corrigido

| Problema | Correção |
|---|---|
| Total diferente de preço x quantidade | recalcula o total |
| Preço diferente do cardápio | usa o preço do cardápio |
| Preço vazio | total dividido pela quantidade |
| Item vazio | o único item do cardápio com aquela categoria e preço |
| Pedido repetido em linhas idênticas | apaga a cópia |
| Forma de pagamento vazia | preenche com "Not informed" |

Os valores antigos ficam na tabela `corrections`. Os outros problemas (como data no futuro ou quantidade negativa) não têm resposta certa: o agente oferece registrar a ocorrência ou alterar com o valor informado.

## Como rodar

Requisitos: Node.js, um banco PostgreSQL (usei o Supabase) e uma chave da API do Gemini.

1. Instale as bibliotecas:

   ```
   npm install
   ```

2. No banco, rode `schema.sql`, importe `restaurant_sales_import.csv` na tabela `restaurant_sales` e rode `actions.sql`.

3. Crie o arquivo `.env`:

   ```
   DATABASE_URL=sua_url_do_postgres
   GEMINI_API_KEY=sua_chave
   ```

4. Inicie o agente:

   ```
   node agent.js
   ```

Exemplo de pedido: `verifique a tabela de vendas e liste quais são as irregularidades encontradas`.

## Dados

Dataset [Restaurant Sales - Dirty Data for Cleaning Training](https://www.kaggle.com/datasets/ahmedmohamed2003/restaurant-sales-dirty-data-for-cleaning-training), de Ahmed Mohamed, no Kaggle, licença [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

O original tinha somente erros de campos vazios. Inseri outros erros de propósito (`inject-errors.js`) para conferir se o agente os encontrava. Os arquivos CSV deste repositório são o original e versões modificadas por mim, sob a mesma licença.

## Limitações

- O agente funciona somente com a tabela `restaurant_sales`, pois as regras de qualidade, o cardápio e as correções foram definidos especificamente para ela.
- Como todo modelo de linguagem, o agente pode alucinar, ou seja, apresentar informações que não vieram do banco. Confira os dados antes de aprovar uma alteração.

## Conceitos aplicados

- **Criar um servidor MCP:** oferecer a consulta e a correção dos dados do banco como ferramentas que uma IA consegue usar.
- **Criar um agente:** programar o ciclo em que o modelo pede uma ferramenta, meu código executa e devolve o resultado, até ele responder.
- **Human-in-the-loop:** pedir aprovação no código antes de qualquer gravação, sem depender de o modelo obedecer.
- **Lidar com alucinação:** o agente chegou a inventar registros (eram 10, a ferramenta devolvia só 5, e o modelo completou o resto). Passei a devolver até 20, proibi na instrução citar o que não veio da ferramenta e conferi as respostas no banco.
