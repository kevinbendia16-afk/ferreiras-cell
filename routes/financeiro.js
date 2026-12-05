const router = require('express').Router();
const pool = require('../db');
const { autoAbrirCaixa } = require('./caixa');

// ─── Visão Geral (Dashboard Financeiro) ───
router.get('/', async (req, res) => {
  const mes = req.query.mes || new Date().toISOString().slice(0, 7);
  const [ano, m] = mes.split('-').map(Number);
  const inicio = mes + '-01';
  const fim = new Date(ano, m, 0).toISOString().slice(0, 10);

  const [receitasRes, despesasRes, contasPendRes, comprasPendRes, custosRes, ultimasContasRes] = await Promise.all([
    pool.query("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='receber' AND status='pago' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    pool.query("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='pagar' AND status='pago' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    pool.query("SELECT COUNT(*) as total FROM contas WHERE status='pendente'"),
    pool.query("SELECT COUNT(*) as total FROM compras WHERE status='pendente'"),
    pool.query("SELECT COALESCE(SUM(valor),0) as total FROM custos_fixos WHERE ativo=true"),
    pool.query("SELECT * FROM contas ORDER BY criado_em DESC LIMIT 10")
  ]);

  const comprasGastoRes = await pool.query("SELECT COALESCE(SUM(valor_total),0) as total FROM compras WHERE status='pago' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]);

  const receitas = Number(receitasRes.rows[0].total);
  const despesas = Number(despesasRes.rows[0].total) + Number(comprasGastoRes.rows[0].total);
  const lucro = receitas - despesas;

  res.render('financeiro/index', {
    mes,
    receitas,
    despesas,
    lucro,
    contasPendentes: Number(contasPendRes.rows[0].total),
    comprasPendentes: Number(comprasPendRes.rows[0].total),
    custosMensais: Number(custosRes.rows[0].total),
    ultimasContas: ultimasContasRes.rows
  });
});

// ─── Contas (a pagar / a receber) ───
router.get('/contas', async (req, res) => {
  const tipo = req.query.tipo || '';
  const status = req.query.status || '';
  let query = 'SELECT * FROM contas WHERE 1=1';
  const params = [];
  let idx = 1;
  if (tipo) { query += ` AND tipo=$${idx++}`; params.push(tipo); }
  if (status) { query += ` AND status=$${idx++}`; params.push(status); }
  query += ' ORDER BY data_vencimento ASC';
  const { rows } = await pool.query(query, params);
  res.render('financeiro/contas', { contas: rows, tipo, status });
});

router.get('/contas/nova', (req, res) => res.render('financeiro/conta-form', { conta: null, error: null }));

router.post('/contas', async (req, res) => {
  const { tipo, descricao, valor, data_vencimento, categoria, observacoes } = req.body;
  await pool.query('INSERT INTO contas (tipo,descricao,valor,data_vencimento,categoria,observacoes) VALUES ($1,$2,$3,$4,$5,$6)',
    [tipo, descricao, valor, data_vencimento || null, categoria || null, observacoes || null]);
  res.redirect('/financeiro/contas');
});

router.get('/contas/:id/editar', async (req, res) => {
  const { rows: [conta] } = await pool.query('SELECT * FROM contas WHERE id=$1', [req.params.id]);
  if (!conta) return res.redirect('/financeiro/contas');
  res.render('financeiro/conta-form', { conta, error: null });
});

router.post('/contas/:id', async (req, res) => {
  const { tipo, descricao, valor, data_vencimento, status, data_pagamento, categoria, observacoes } = req.body;
  await pool.query('UPDATE contas SET tipo=$1,descricao=$2,valor=$3,data_vencimento=$4,status=$5,data_pagamento=$6,categoria=$7,observacoes=$8 WHERE id=$9',
    [tipo, descricao, valor, data_vencimento || null, status, data_pagamento || null, categoria || null, observacoes || null, req.params.id]);
  res.redirect('/financeiro/contas');
});

router.post('/contas/:id/pagar', async (req, res) => {
  const { forma_pagamento, data_pagamento } = req.body;
  const { rows: [conta] } = await pool.query('SELECT * FROM contas WHERE id=$1', [req.params.id]);
  if (!conta || conta.status === 'pago') return res.redirect('/financeiro/contas');

  await pool.query("UPDATE contas SET status='pago', data_pagamento=$1, observacoes=COALESCE(observacoes,'')||$2 WHERE id=$3",
    [data_pagamento || new Date().toISOString().slice(0,10), forma_pagamento ? '\nPago via: '+forma_pagamento : '', req.params.id]);

  const caixaId = await autoAbrirCaixa(req.session.user.id);
  if (caixaId) {
    const tipoCaixa = conta.tipo === 'receber' ? 'entrada' : 'saida';
    await pool.query(
      'INSERT INTO movimentacoes_caixa (caixa_id,tipo,categoria,descricao,valor,forma_pagamento,referencia_tipo,referencia_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [caixaId, tipoCaixa, conta.categoria || 'Conta', conta.descricao, conta.valor, forma_pagamento || 'Pix', 'conta', conta.id]
    );
  }
  res.redirect('/financeiro/contas');
});

router.post('/contas/:id/estornar', async (req, res) => {
  await pool.query("UPDATE contas SET status='pendente', data_pagamento=NULL WHERE id=$1", [req.params.id]);
  res.redirect('/financeiro/contas');
});

router.post('/contas/:id/excluir', async (req, res) => {
  await pool.query('DELETE FROM contas WHERE id=$1', [req.params.id]);
  res.redirect('/financeiro/contas');
});

// ─── Compras (fornecedores) ───
router.get('/compras', async (req, res) => {
  const status = req.query.status || '';
  let query = 'SELECT * FROM compras WHERE 1=1';
  const params = [];
  if (status) { query += ' AND status=$1'; params.push(status); }
  query += ' ORDER BY data_compra DESC';
  const { rows } = await pool.query(query, params);
  res.render('financeiro/compras', { compras: rows, status });
});

router.get('/compras/nova', async (req, res) => {
  const { rows: produtos } = await pool.query('SELECT id,nome,preco_custo,estoque_atual FROM produtos ORDER BY nome');
  res.render('financeiro/compra-form', { compra: null, produtos, itens: [], error: null });
});

router.post('/compras', async (req, res) => {
  const { fornecedor, data_compra, forma_pagamento, observacoes, itens } = req.body;
  const parsedItens = JSON.parse(itens || '[]');
  const valorTotal = parsedItens.reduce((sum, i) => sum + (Number(i.preco_unitario) * Number(i.quantidade)), 0);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [compra] } = await client.query(
      'INSERT INTO compras (fornecedor,data_compra,forma_pagamento,valor_total,observacoes) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [fornecedor, data_compra || new Date(), forma_pagamento || null, valorTotal, observacoes || null]
    );
    for (const item of parsedItens) {
      const sub = Number(item.preco_unitario) * Number(item.quantidade);
      await client.query(
        'INSERT INTO compra_itens (compra_id,produto_id,quantidade,preco_unitario,subtotal) VALUES ($1,$2,$3,$4,$5)',
        [compra.id, item.produto_id, item.quantidade, item.preco_unitario, sub]
      );
    }
    await client.query('COMMIT');
    res.redirect('/financeiro/compras/' + compra.id);
  } catch (err) {
    await client.query('ROLLBACK');
    const { rows: produtos } = await pool.query('SELECT id,nome,preco_custo,estoque_atual FROM produtos ORDER BY nome');
    res.render('financeiro/compra-form', { compra: null, produtos, itens: [], error: err.message });
  } finally {
    client.release();
  }
});

router.get('/compras/:id', async (req, res) => {
  const { rows: [compra] } = await pool.query('SELECT * FROM compras WHERE id=$1', [req.params.id]);
  if (!compra) return res.redirect('/financeiro/compras');
  const { rows: itens } = await pool.query(
    'SELECT ci.*, p.nome as produto_nome FROM compra_itens ci LEFT JOIN produtos p ON ci.produto_id=p.id WHERE ci.compra_id=$1',
    [req.params.id]
  );
  res.render('financeiro/compra-show', { compra, itens });
});

router.post('/compras/:id/pagar', async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [compra] } = await client.query('SELECT * FROM compras WHERE id=$1', [req.params.id]);
    if (!compra || compra.status === 'pago') { client.release(); return res.redirect('/financeiro/compras/' + req.params.id); }

    await client.query("UPDATE compras SET status='pago', data_pagamento=CURRENT_DATE WHERE id=$1", [req.params.id]);
    const { rows: itens } = await client.query('SELECT produto_id, quantidade FROM compra_itens WHERE compra_id=$1', [req.params.id]);
    for (const item of itens) {
      await client.query('UPDATE produtos SET estoque_atual = estoque_atual + $1 WHERE id=$2', [item.quantidade, item.produto_id]);
    }

    await client.query(
      "INSERT INTO contas (tipo,descricao,valor,data_vencimento,status,data_pagamento,categoria) VALUES ('pagar',$1,$2,CURRENT_DATE,'pago',CURRENT_DATE,'Compra Estoque')",
      [`Compra #${compra.id} - ${compra.fornecedor || 'Fornecedor'}`, compra.valor_total]
    );

    const caixaId = await autoAbrirCaixa(req.session.user.id);
    if (caixaId) {
      await client.query(
        'INSERT INTO movimentacoes_caixa (caixa_id,tipo,categoria,descricao,valor,forma_pagamento,referencia_tipo,referencia_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [caixaId, 'saida', 'Compra Estoque', `Compra #${compra.id}`, compra.valor_total, compra.forma_pagamento || 'Pix', 'compra', compra.id]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  res.redirect('/financeiro/compras/' + req.params.id);
});

router.post('/compras/:id/cancelar', async (req, res) => {
  await pool.query("UPDATE compras SET status='cancelado' WHERE id=$1", [req.params.id]);
  res.redirect('/financeiro/compras/' + req.params.id);
});

// ─── Custos Fixos ───
router.get('/custos', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM custos_fixos ORDER BY descricao');
  const totalMensal = rows.filter(c => c.ativo).reduce((sum, c) => sum + Number(c.valor), 0);
  res.render('financeiro/custos', { custos: rows, totalMensal });
});

router.post('/custos', async (req, res) => {
  const { descricao, valor, dia_vencimento, categoria } = req.body;
  await pool.query('INSERT INTO custos_fixos (descricao,valor,dia_vencimento,categoria) VALUES ($1,$2,$3,$4)',
    [descricao, valor, dia_vencimento || 1, categoria || null]);
  res.redirect('/financeiro/custos');
});

router.post('/custos/:id/toggle', async (req, res) => {
  await pool.query('UPDATE custos_fixos SET ativo = NOT ativo WHERE id=$1', [req.params.id]);
  res.redirect('/financeiro/custos');
});

router.post('/custos/:id/excluir', async (req, res) => {
  await pool.query('DELETE FROM custos_fixos WHERE id=$1', [req.params.id]);
  res.redirect('/financeiro/custos');
});

// ─── Relatórios ───
router.get('/relatorios', async (req, res) => {
  const de = req.query.de || new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10);
  const ate = req.query.ate || new Date().toISOString().slice(0, 10);

  const [receitasRes, despesasRes, comprasRes, vendasRes, osRes] = await Promise.all([
    pool.query("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='receber' AND status='pago' AND data_pagamento BETWEEN $1 AND $2", [de, ate]),
    pool.query("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='pagar' AND status='pago' AND data_pagamento BETWEEN $1 AND $2", [de, ate]),
    pool.query("SELECT COALESCE(SUM(valor_total),0) as total, COUNT(*) as qtd FROM compras WHERE status='pago' AND data_pagamento BETWEEN $1 AND $2", [de, ate]),
    pool.query("SELECT COALESCE(SUM(valor_total),0) as total, COUNT(*) as qtd FROM vendas WHERE criado_em::date BETWEEN $1 AND $2", [de, ate]),
    pool.query("SELECT COALESCE(SUM(valor_total),0) as total, COUNT(*) as qtd FROM ordens_servico WHERE status='entregue' AND criado_em::date BETWEEN $1 AND $2", [de, ate])
  ]);

  const receitas = Number(receitasRes.rows[0].total);
  const despesas = Number(despesasRes.rows[0].total) + Number(comprasRes.rows[0].total);

  res.render('financeiro/relatorios', {
    de, ate,
    receitas,
    despesas,
    lucro: receitas - despesas,
    compras: comprasRes.rows[0],
    vendas: vendasRes.rows[0],
    os: osRes.rows[0]
  });
});

// ─── DRE ───
router.get('/dre', async (req, res) => {
  const mes = req.query.mes || new Date().toISOString().slice(0, 7);
  const [ano, m] = mes.split('-').map(Number);
  const inicio = mes + '-01';
  const fim = new Date(ano, m, 0).toISOString().slice(0, 10);

  const safeQuery = async (sql, params) => {
    try { return (await pool.query(sql, params)).rows; } catch(e) { console.error('DRE query error:', e.message); return []; }
  };

  const [
    receitaOS, receitaVendas, receitaOutras,
    custosPecasOS, custosCompras,
    despesasFixas, despesasPagar,
    receitasPorCat, despesasPorCat,
    evolucao
  ] = await Promise.all([
    safeQuery("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='receber' AND status='pago' AND categoria IN ('Ordem de Serviço','Sinal OS') AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    safeQuery("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='receber' AND status='pago' AND categoria='Venda Balcão' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    safeQuery("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='receber' AND status='pago' AND categoria NOT IN ('Ordem de Serviço','Sinal OS','Venda Balcão') AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    safeQuery("SELECT COALESCE(SUM(op.preco_custo * op.quantidade),0) as total FROM os_pecas op JOIN ordens_servico os ON op.ordem_id=os.id WHERE os.status='entregue' AND op.brinde=false AND os.criado_em::date BETWEEN $1 AND $2", [inicio, fim]),
    safeQuery("SELECT COALESCE(SUM(valor_total),0) as total FROM compras WHERE status='pago' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    safeQuery("SELECT COALESCE(SUM(valor),0) as total FROM custos_fixos WHERE ativo=true", []),
    safeQuery("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='pagar' AND status='pago' AND categoria NOT IN ('Compra Estoque') AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    safeQuery("SELECT categoria, SUM(valor) as total FROM contas WHERE tipo='receber' AND status='pago' AND data_pagamento BETWEEN $1 AND $2 GROUP BY categoria ORDER BY total DESC", [inicio, fim]),
    safeQuery("SELECT categoria, SUM(valor) as total FROM contas WHERE tipo='pagar' AND status='pago' AND data_pagamento BETWEEN $1 AND $2 GROUP BY categoria ORDER BY total DESC", [inicio, fim]),
    safeQuery(`SELECT to_char(d.mes, 'YYYY-MM') as mes,
      COALESCE(r.total, 0) as receitas, COALESCE(d2.total, 0) as despesas
      FROM generate_series(
        date_trunc('month', $1::date) - interval '5 months',
        date_trunc('month', $1::date),
        '1 month'
      ) d(mes)
      LEFT JOIN LATERAL (
        SELECT SUM(valor) as total FROM contas WHERE tipo='receber' AND status='pago'
        AND data_pagamento >= d.mes AND data_pagamento < d.mes + interval '1 month'
      ) r ON true
      LEFT JOIN LATERAL (
        SELECT SUM(valor) as total FROM contas WHERE tipo='pagar' AND status='pago'
        AND data_pagamento >= d.mes AND data_pagamento < d.mes + interval '1 month'
      ) d2 ON true
      ORDER BY d.mes`, [inicio])
  ]);

  const rOS = Number(receitaOS[0]?.total || 0);
  const rVendas = Number(receitaVendas[0]?.total || 0);
  const rOutras = Number(receitaOutras[0]?.total || 0);
  const receitaBruta = rOS + rVendas + rOutras;

  const cPecas = Number(custosPecasOS[0]?.total || 0);
  const cCompras = Number(custosCompras[0]?.total || 0);
  const custoVariavel = cPecas + cCompras;

  const lucroBruto = receitaBruta - custoVariavel;

  const dFixas = Number(despesasFixas[0]?.total || 0);
  const dPagar = Number(despesasPagar[0]?.total || 0);
  const despesaOperacional = dFixas + dPagar;

  const resultadoLiquido = lucroBruto - despesaOperacional;

  const margemBruta = receitaBruta > 0 ? (lucroBruto / receitaBruta * 100) : 0;
  const margemLiquida = receitaBruta > 0 ? (resultadoLiquido / receitaBruta * 100) : 0;

  res.render('financeiro/dre', {
    mes,
    receitaBruta, rOS, rVendas, rOutras,
    custoVariavel, cPecas, cCompras,
    lucroBruto,
    despesaOperacional, dFixas, dPagar,
    resultadoLiquido,
    margemBruta, margemLiquida,
    receitasPorCat, despesasPorCat,
    evolucao
  });
});

// ─── Relatório Contábil ───
router.get('/contabil', async (req, res) => {
  const tipo = req.query.tipo || 'mensal';
  let inicio, fim, label;
  const agora = new Date();

  if (tipo === 'anual') {
    const ano = Number(req.query.ano) || agora.getFullYear();
    inicio = `${ano}-01-01`;
    fim = `${ano}-12-31`;
    label = `Ano ${ano}`;
  } else {
    const mes = req.query.mes || agora.toISOString().slice(0, 7);
    const [a, m] = mes.split('-').map(Number);
    inicio = mes + '-01';
    fim = new Date(a, m, 0).toISOString().slice(0, 10);
    const meses = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    label = `${meses[m-1]} ${a}`;
  }

  const sq = async (sql, params) => {
    try { return (await pool.query(sql, params)).rows; } catch(e) { console.error('Contabil:', e.message); return []; }
  };

  const [
    recReceber, recPagar, recReceberPend, recPagarPend,
    vendasRows, osRows, comprasRows,
    recPorCat, despPorCat,
    contasReceber, contasPagar,
    caixaRows, custosFixos,
    estoqueSummary, produtosMaisVendidos,
    evolMensal
  ] = await Promise.all([
    sq("SELECT COALESCE(SUM(valor),0) as total, COUNT(*) as qtd FROM contas WHERE tipo='receber' AND status='pago' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    sq("SELECT COALESCE(SUM(valor),0) as total, COUNT(*) as qtd FROM contas WHERE tipo='pagar' AND status='pago' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    sq("SELECT COALESCE(SUM(valor),0) as total, COUNT(*) as qtd FROM contas WHERE tipo='receber' AND status='pendente' AND data_vencimento BETWEEN $1 AND $2", [inicio, fim]),
    sq("SELECT COALESCE(SUM(valor),0) as total, COUNT(*) as qtd FROM contas WHERE tipo='pagar' AND status='pendente' AND data_vencimento BETWEEN $1 AND $2", [inicio, fim]),
    sq("SELECT COALESCE(SUM(valor_total),0) as total, COUNT(*) as qtd, COALESCE(AVG(valor_total),0) as media FROM vendas WHERE criado_em::date BETWEEN $1 AND $2", [inicio, fim]),
    sq("SELECT COUNT(*) as total, COUNT(*) FILTER(WHERE status='entregue') as entregues, COALESCE(SUM(CASE WHEN status='entregue' THEN valor_total ELSE 0 END),0) as faturamento FROM ordens_servico WHERE criado_em::date BETWEEN $1 AND $2", [inicio, fim]),
    sq("SELECT COALESCE(SUM(valor_total),0) as total, COUNT(*) as qtd FROM compras WHERE status='pago' AND data_pagamento BETWEEN $1 AND $2", [inicio, fim]),
    sq("SELECT COALESCE(categoria,'Sem categoria') as categoria, SUM(valor) as total, COUNT(*) as qtd FROM contas WHERE tipo='receber' AND status='pago' AND data_pagamento BETWEEN $1 AND $2 GROUP BY categoria ORDER BY total DESC", [inicio, fim]),
    sq("SELECT COALESCE(categoria,'Sem categoria') as categoria, SUM(valor) as total, COUNT(*) as qtd FROM contas WHERE tipo='pagar' AND status='pago' AND data_pagamento BETWEEN $1 AND $2 GROUP BY categoria ORDER BY total DESC", [inicio, fim]),
    sq("SELECT id, descricao, valor, data_vencimento, status, data_pagamento, categoria FROM contas WHERE tipo='receber' AND data_pagamento BETWEEN $1 AND $2 AND status='pago' ORDER BY data_pagamento", [inicio, fim]),
    sq("SELECT id, descricao, valor, data_vencimento, status, data_pagamento, categoria FROM contas WHERE tipo='pagar' AND data_pagamento BETWEEN $1 AND $2 AND status='pago' ORDER BY data_pagamento", [inicio, fim]),
    sq(`SELECT COALESCE(SUM(CASE WHEN tipo='entrada' THEN valor ELSE 0 END),0) as entradas,
        COALESCE(SUM(CASE WHEN tipo='saida' THEN valor ELSE 0 END),0) as saidas,
        COUNT(*) as movimentacoes
        FROM movimentacoes_caixa mc JOIN caixa c ON mc.caixa_id=c.id
        WHERE mc.criado_em::date BETWEEN $1 AND $2`, [inicio, fim]),
    sq("SELECT descricao, valor, categoria FROM custos_fixos WHERE ativo=true ORDER BY valor DESC", []),
    sq("SELECT COUNT(*) as total_produtos, COALESCE(SUM(estoque_atual),0) as total_itens, COALESCE(SUM(estoque_atual * preco_custo),0) as valor_estoque, COUNT(*) FILTER(WHERE estoque_atual <= estoque_minimo) as abaixo_minimo FROM produtos", []),
    sq(`SELECT p.nome, SUM(vi.quantidade) as qtd_vendida, SUM(vi.subtotal) as faturamento
        FROM venda_itens vi JOIN produtos p ON vi.produto_id=p.id
        JOIN vendas v ON vi.venda_id=v.id
        WHERE v.criado_em::date BETWEEN $1 AND $2
        GROUP BY p.nome ORDER BY qtd_vendida DESC LIMIT 10`, [inicio, fim]),
    sq(`SELECT to_char(d.mes, 'YYYY-MM') as mes,
        COALESCE(r.total, 0) as receitas, COALESCE(dp.total, 0) as despesas
        FROM generate_series(
          date_trunc('month', $1::date),
          date_trunc('month', $2::date),
          '1 month'
        ) d(mes)
        LEFT JOIN LATERAL (SELECT SUM(valor) as total FROM contas WHERE tipo='receber' AND status='pago' AND data_pagamento >= d.mes AND data_pagamento < d.mes + interval '1 month') r ON true
        LEFT JOIN LATERAL (SELECT SUM(valor) as total FROM contas WHERE tipo='pagar' AND status='pago' AND data_pagamento >= d.mes AND data_pagamento < d.mes + interval '1 month') dp ON true
        ORDER BY d.mes`, [inicio, fim])
  ]);

  const totalReceitas = Number(recReceber[0]?.total || 0);
  const totalDespesas = Number(recPagar[0]?.total || 0);
  const totalCompras = Number(comprasRows[0]?.total || 0);
  const resultado = totalReceitas - totalDespesas - totalCompras;

  res.render('financeiro/contabil', {
    tipo, inicio, fim, label,
    totalReceitas, qtdReceitas: Number(recReceber[0]?.qtd || 0),
    totalDespesas, qtdDespesas: Number(recPagar[0]?.qtd || 0),
    pendReceber: Number(recReceberPend[0]?.total || 0), qtdPendReceber: Number(recReceberPend[0]?.qtd || 0),
    pendPagar: Number(recPagarPend[0]?.total || 0), qtdPendPagar: Number(recPagarPend[0]?.qtd || 0),
    vendas: vendasRows[0] || { total: 0, qtd: 0, media: 0 },
    os: osRows[0] || { total: 0, entregues: 0, faturamento: 0 },
    compras: { total: totalCompras, qtd: Number(comprasRows[0]?.qtd || 0) },
    recPorCat, despPorCat,
    contasReceber, contasPagar,
    caixa: caixaRows[0] || { entradas: 0, saidas: 0, movimentacoes: 0 },
    custosFixos,
    estoque: estoqueSummary[0] || { total_produtos: 0, total_itens: 0, valor_estoque: 0, abaixo_minimo: 0 },
    produtosMaisVendidos,
    evolMensal,
    resultado
  });
});

module.exports = router;
