const router = require('express').Router();
const pool = require('../db');

router.get('/', async (req, res) => {
  const periodo = req.query.periodo || '30';
  const dias = Number(periodo) || 30;

  const [maisVendidos, maisUsadosOS, brindesDados, vendasPorDia] = await Promise.all([
    pool.query(`SELECT p.id, p.nome, p.estoque_atual,
      COALESCE(SUM(vi.quantidade),0) as qtd_vendas,
      COALESCE(SUM(vi.subtotal),0) as total_vendas
      FROM produtos p
      LEFT JOIN venda_itens vi ON vi.produto_id=p.id
      LEFT JOIN vendas v ON vi.venda_id=v.id AND v.criado_em >= NOW() - INTERVAL '${dias} days'
      GROUP BY p.id, p.nome, p.estoque_atual
      ORDER BY qtd_vendas DESC LIMIT 15`),
    pool.query(`SELECT p.nome,
      COALESCE(SUM(op.quantidade),0) as qtd,
      COALESCE(SUM(op.subtotal),0) as total
      FROM produtos p
      JOIN os_pecas op ON op.produto_id=p.id AND COALESCE(op.brinde, false) = false
      JOIN ordens_servico os ON op.ordem_id=os.id AND os.criado_em >= NOW() - INTERVAL '${dias} days'
      GROUP BY p.nome ORDER BY qtd DESC LIMIT 10`),
    pool.query(`SELECT p.nome, COALESCE(SUM(op.quantidade),0) as qtd
      FROM produtos p
      JOIN os_pecas op ON op.produto_id=p.id AND op.brinde = true
      JOIN ordens_servico os ON op.ordem_id=os.id AND os.criado_em >= NOW() - INTERVAL '${dias} days'
      GROUP BY p.nome ORDER BY qtd DESC LIMIT 10`),
    pool.query(`SELECT d::date as dia, COALESCE(SUM(vi.quantidade),0) as qtd
      FROM generate_series(CURRENT_DATE - INTERVAL '${Math.min(dias, 30)} days', CURRENT_DATE, '1 day') d
      LEFT JOIN vendas v ON v.criado_em::date = d::date
      LEFT JOIN venda_itens vi ON vi.venda_id = v.id
      GROUP BY d::date ORDER BY d::date`)
  ]);

  res.render('relatorios/produtos', {
    maisVendidos: maisVendidos.rows,
    maisUsadosOS: maisUsadosOS.rows,
    brindesDados: brindesDados.rows,
    vendasPorDia: vendasPorDia.rows,
    periodo: dias
  });
});

module.exports = router;
