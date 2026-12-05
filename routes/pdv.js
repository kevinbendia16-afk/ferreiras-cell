const router = require('express').Router();
const pool = require('../db');

router.get('/', async (req, res) => {
  const { rows: produtos } = await pool.query(`SELECT p.*, cp.nome as categoria_nome FROM produtos p
    LEFT JOIN categorias_produto cp ON p.categoria_id=cp.id WHERE p.estoque_atual > 0 ORDER BY cp.nome, p.nome`);
  const { rows: clientes } = await pool.query('SELECT id, nome FROM clientes ORDER BY nome');
  res.render('pdv/index', { produtos, clientes });
});

router.post('/vender', async (req, res) => {
  const { cliente_id, forma_pagamento, pagamentos, itens } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let valorTotal = 0;
    const parsedItens = JSON.parse(itens);
    const parsedPagamentos = pagamentos ? JSON.parse(pagamentos) : [{ forma: forma_pagamento, valor: null }];

    const { rows: [venda] } = await client.query(
      'INSERT INTO vendas (cliente_id, usuario_id, forma_pagamento) VALUES ($1,$2,$3) RETURNING id',
      [cliente_id || null, req.session.user.id, forma_pagamento]
    );

    for (const item of parsedItens) {
      const { rows: [prod] } = await client.query('SELECT preco_venda, estoque_atual FROM produtos WHERE id=$1', [item.produto_id]);
      if (!prod || prod.estoque_atual < item.quantidade) throw new Error(`Estoque insuficiente: ${item.produto_id}`);
      const isBrinde = !!item.brinde;
      const precoUnit = isBrinde ? 0 : prod.preco_venda;
      const subtotal = precoUnit * item.quantidade;
      valorTotal += subtotal;
      await client.query('INSERT INTO venda_itens (venda_id,produto_id,quantidade,preco_unitario,subtotal) VALUES ($1,$2,$3,$4,$5)',
        [venda.id, item.produto_id, item.quantidade, precoUnit, subtotal]);
      await client.query('UPDATE produtos SET estoque_atual=estoque_atual-$1 WHERE id=$2', [item.quantidade, item.produto_id]);
    }

    await client.query('UPDATE vendas SET valor_total=$1 WHERE id=$2', [valorTotal, venda.id]);

    if (valorTotal > 0) {
      if (parsedPagamentos[0].valor === null) parsedPagamentos[0].valor = valorTotal;

      await client.query(
        "INSERT INTO contas (tipo,descricao,valor,data_vencimento,status,data_pagamento,categoria) VALUES ('receber',$1,$2,CURRENT_DATE,'pago',CURRENT_DATE,'Venda Balcão')",
        [`Venda #${venda.id}`, valorTotal]
      );

      const { rows: [caixaAberto] } = await client.query("SELECT id FROM caixa WHERE status='aberto' ORDER BY data_abertura DESC LIMIT 1");
      if (caixaAberto) {
        for (const pgto of parsedPagamentos) {
          await client.query('INSERT INTO movimentacoes_caixa (caixa_id,tipo,categoria,descricao,valor,forma_pagamento,referencia_tipo,referencia_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            [caixaAberto.id, 'entrada', 'Venda balcão', `Venda #${venda.id}`, pgto.valor, pgto.forma, 'venda', venda.id]);
        }
      }
    }

    await client.query('COMMIT');
    res.json({ ok: true, venda_id: venda.id, valor_total: valorTotal });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
});

router.post('/brinde', async (req, res) => {
  try {
    const { produto_id, quantidade } = req.body;
    const qtd = Number(quantidade) || 1;
    const { rows: [prod] } = await pool.query('SELECT nome, estoque_atual FROM produtos WHERE id=$1', [produto_id]);
    if (!prod || prod.estoque_atual < qtd) return res.status(400).json({ error: 'Estoque insuficiente' });
    await pool.query('UPDATE produtos SET estoque_atual=estoque_atual-$1 WHERE id=$2', [qtd, produto_id]);
    res.json({ ok: true, produto: prod.nome, quantidade: qtd });
  } catch (err) {
    console.error('Erro brinde PDV:', err);
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
