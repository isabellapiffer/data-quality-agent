# Regras de qualidade: tabela restaurant_sales

Cada linha da tabela é um item vendido. Cada regra descreve como o dado deve ser. O que não obedece é um problema.

## O total deve ser preço vezes quantidade
- Regra: `order_total` = `price` x `quantity`. O restaurante não dá desconto nem cobra taxa de serviço.
- Gravidade: alta.
- Motivo: o faturamento fica errado.

## O pedido não pode se repetir
- Regra: cada `order_id` aparece uma única vez.
- Gravidade: alta.
- Motivo: a venda é contada duas vezes.

## A quantidade deve ser maior que zero
- Regra: `quantity` > 0.
- Gravidade: alta.
- Motivo: não existe venda de zero ou de menos itens.

## O preço deve ser maior que zero e menor que 100
- Regra: `price` > 0 e `price` < 100.
- Gravidade: alta.
- Motivo: fora dessa faixa, o preço não existe no cardápio.

## O preço deve ser o do cardápio
- Regra: o `price` de cada `item` deve ser igual ao preço do cardápio (`menu.md`). O preço é fixo e não há desconto.
- Gravidade: alta.
- Motivo: o cliente paga a mais ou o restaurante recebe a menos.

## A data da venda não pode ser no futuro
- Regra: `order_date` <= hoje.
- Gravidade: alta.
- Motivo: o caixa é fechado por dia. A venda falta no fechamento do dia em que aconteceu e aparece no fechamento de um dia futuro, em que não aconteceu.

## Preço, quantidade e total devem estar preenchidos
- Regra: `price`, `quantity` e `order_total` não podem ficar vazios.
- Gravidade: média.
- Motivo: não dá para conferir a venda, e atrapalha controles fora da tabela, como o estoque.

## O item deve estar preenchido
- Regra: `item` não pode ficar vazio.
- Gravidade: média.
- Motivo: não se sabe o que foi vendido.

## A forma de pagamento deve estar preenchida
- Regra: `payment_method` não pode ficar vazio.
- Gravidade: média.
- Motivo: o valor entrou, mas dá trabalho no fechamento achar a origem da sobra em dinheiro ou a venda correspondente no extrato do cartão.
