const router = require('express').Router();
const pool = require('../db');

router.get('/', async (req, res) => {
  const periodo = req.query.periodo || 'semana';
  let filtroData = '';
  if (periodo === 'hoje') filtroData = "AND v.criado_em::date = CURRENT_DATE";
  else if (periodo === 'ontem') filtroData = "AND v.criado_em::date = CURRENT_DATE - 1";
  else if (periodo === 'semana') filtroData = "AND v.criado_em >= CURRENT_DATE - 7";
  else if (periodo === 'mes') filtroData = "AND v.criado_em >= date_trunc('month', CURRENT_DATE)";

  const { rows } = await pool.query(`
    SELECT v.*, u.nome as vendedor_nome, c.nome as cliente_nome,
    (SELECT json_agg(json_build_object('nome', p.nome, 'qtd', vi.quantidade, 'preco', vi.preco_unitario, 'subtotal', vi.subtotal))
     FROM venda_itens vi JOIN produtos p ON vi.produto_id=p.id WHERE vi.venda_id=v.id) as itens_json,
    (SELECT string_agg(p.nome || ' x' || vi.quantidade, ', ')
     FROM venda_itens vi JOIN produtos p ON vi.produto_id=p.id WHERE vi.venda_id=v.id) as itens_desc
    FROM vendas v
    LEFT JOIN usuarios u ON v.usuario_id=u.id
    LEFT JOIN clientes c ON v.cliente_id=c.id
    WHERE 1=1 ${filtroData}
    ORDER BY v.criado_em DESC LIMIT 200
  `);

  const totais = { vendas: rows.length, valor: 0, pix: 0, dinheiro: 0, cartao: 0 };
  rows.forEach(v => {
    const val = Number(v.valor_total);
    totais.valor += val;
    if (v.forma_pagamento === 'Pix') totais.pix += val;
    else if (v.forma_pagamento === 'Dinheiro') totais.dinheiro += val;
    else totais.cartao += val;
  });

  res.render('vendas/index', { vendas: rows, periodo, totais });
});

router.get('/:id', async (req, res) => {
  const { rows: [venda] } = await pool.query(
    `SELECT v.*, u.nome as vendedor_nome, c.nome as cliente_nome
     FROM vendas v LEFT JOIN usuarios u ON v.usuario_id=u.id
     LEFT JOIN clientes c ON v.cliente_id=c.id WHERE v.id=$1`, [req.params.id]);
  if (!venda) return res.redirect('/vendas');
  const { rows: itens } = await pool.query(
    'SELECT vi.*, p.nome as produto_nome FROM venda_itens vi JOIN produtos p ON vi.produto_id=p.id WHERE vi.venda_id=$1', [req.params.id]);
  res.render('vendas/show', { venda, itens });
});

module.exports = router;
