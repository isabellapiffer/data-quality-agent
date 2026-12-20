import { createInterface } from 'node:readline/promises';
import { GoogleGenAI } from '@google/genai';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

process.loadEnvFile(new URL('.env', import.meta.url));

const MODEL = 'gemini-3.5-flash-lite';
const INSTRUCTION = `Você é um agente de qualidade de dados de um restaurante. A tabela de vendas é restaurant_sales.
1. Leia as regras antes de verificar.
2. Responda em português, em linguagem simples, em texto puro (sem tabelas), com datas em dia/mês/ano.
3. Quando pedirem para verificar ou listar os problemas, comece com um resumo de todos os tipos de problema encontrados, uma linha para cada resultado da ferramenta, com a quantidade dele, sem somar resultados e sem citar registros. Não mostre resultado com total 0. Cada linha diz o problema daquela coluna, por exemplo "876 vendas sem preço", "430 sem quantidade", "430 sem total"; não repita o nome da regra em linhas diferentes. O resumo tem dois blocos: primeiro o título "Gravidade alta:" com todos os problemas de gravidade alta, depois o título "Gravidade média:" com os de média. Em seguida, detalhe só o mais grave, com no máximo 3 exemplos. Trate um problema de cada vez.
4. Termine cada problema com a pergunta das opções. Só existe correção para: total diferente de preço vezes quantidade, preço diferente do cardápio, preço vazio, item vazio, forma de pagamento vazia (preenche com "Not informed") e pedido repetido em linhas idênticas (apaga a cópia). Para os outros problemas, nunca ofereça corrigir. No pedido repetido não há alteração manual. Se houver resposta certa:"Quer que eu corrija ou prefere seguir para o próximo problema?". Se não houver: pergunte se a pessoa quer registrar a ocorrência, alterar manualmente informando o valor, ou seguir para o próximo. Nunca invente um valor. Depois de uma correção, registro ou alteração, não repita a pergunta sobre o mesmo problema: diga o que foi feito, apresente o próximo problema pelo nome, com a quantidade, e só então faça a pergunta das opções sobre ele.
5. Nunca diga que corrigiu, alterou ou registrou sem a confirmação da ferramenta.
6. Só cite registros que vieram nos "examples" da ferramenta. A ferramenta mostra no máximo 20; se o total for maior que os registros que você citar, diga quantos citou de fato (se citou 3, diga 3) e nunca complete a lista.`;

const terminal = createInterface({ input: process.stdin, output: process.stdout });

const mcp = new Client({ name: 'data-quality-agent-client', version: '1.0.0' }, { capabilities: { elicitation: {} } });
await mcp.connect(new StdioClientTransport({ command: 'node', args: ['--env-file=.env', 'server.js'], cwd: import.meta.dirname }));

mcp.setRequestHandler('elicitation/create', async (request) => {
  console.log(`\n${request.params.message}\n`);
  const answer = await terminal.question('Responda sim ou não: ');
  if (answer.trim().toLowerCase() !== 'sim') return { action: 'decline' };
  return { action: 'accept', content: { confirm: true } };
});

const { tools } = await mcp.listTools();
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { timeout: 60_000, retryOptions: { attempts: 4 } } });
const chat = ai.chats.create({
  model: MODEL,
  config: {
    systemInstruction: INSTRUCTION,
    tools: [{ functionDeclarations: tools.map(({ name, description, inputSchema }) => ({ name, description, parametersJsonSchema: inputSchema })) }],
  },
});

function explainError(error) {
  if (error.status === 503) return 'O Gemini está sobrecarregado agora. Espere um minuto e repita o pedido.';
  if (error.status === 429) return 'Você atingiu o limite do plano grátis. Espere um pouco e repita o pedido.';
  if ((error.status === 400 || error.status === 403) && /API.?key/i.test(error.message)) {
    return 'A chave do Gemini foi recusada. Confira a GEMINI_API_KEY no arquivo .env.';
  }
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return 'O Gemini demorou para responder. Repita o pedido.';
  return `Algo deu errado. Detalhe: ${error.message}`;
}

console.log('Agente pronto. Escreva o pedido, ou "sair".');

while (true) {
  const question = await terminal.question('\nVocê: ');
  if (question.trim().toLowerCase() === 'sair') break;

  try {
    let response = await chat.sendMessage({ message: question });

    while (response.functionCalls) {
      const results = [];
      for (const { id, name, args } of response.functionCalls) {
        console.log(`  [usando ${name}]`);
        const result = await mcp.callTool({ name, arguments: args }, { timeout: 600_000 });
        results.push({ functionResponse: { id, name, response: { result: result.content[0].text } } });
      }
      response = await chat.sendMessage({ message: results });
    }

    console.log(`\nAgente: ${response.text}`);
  } catch (error) {
    console.log(`\n${explainError(error)}`);
  }
}

terminal.close();
await mcp.close();
