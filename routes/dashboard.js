const router = require('express').Router();
const pool = require('../db');

router.get('/', async (req, res) => {
  try {
    const hoje = new Date().toISOString().slice(0, 10);
    const mesInicio = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10);
    const mesFim = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).toISOString().slice(0, 10);

    const [osAbertas, osHoje, faturamentoHoje, estoqueBaixo, totalClientes, faturamentoMesRes, osEntreguesRes, ticketMedioRes] = await Promise.all([
      pool.query("SELECT COUNT(*) as total FROM ordens_servico WHERE status NOT IN ('entregue','cancelada')"),
      pool.query("SELECT COUNT(*) as total FROM ordens_servico WHERE DATE(criado_em)=$1", [hoje]),
      pool.query(`SELECT COALESCE(SUM(valor),0) as total FROM movimentacoes_caixa mc
        JOIN caixa c ON mc.caixa_id=c.id WHERE DATE(mc.criado_em)=$1 AND mc.tipo='entrada'`, [hoje]),
      pool.query("SELECT COUNT(*) as total FROM produtos WHERE estoque_atual <= estoque_minimo AND estoque_atual >= 0"),
      pool.query("SELECT COUNT(*) as total FROM clientes"),
      pool.query("SELECT COALESCE(SUM(valor),0) as total FROM contas WHERE tipo='receber' AND status='pago' AND data_pagamento BETWEEN $1 AND $2", [mesInicio, mesFim]),
      pool.query("SELECT COUNT(*) as total FROM ordens_servico WHERE status='entregue' AND criado_em::date BETWEEN $1 AND $2", [mesInicio, mesFim]),
      pool.query("SELECT COALESCE(AVG(valor_total),0) as media FROM ordens_servico WHERE status='entregue' AND valor_total > 0 AND criado_em::date BETWEEN $1 AND $2", [mesInicio, mesFim])
    ]);

    const [ultimasOS, osAtrasadas, osProntas] = await Promise.all([
      pool.query(`SELECT os.*, c.nome as cliente_nome FROM ordens_servico os
        LEFT JOIN clientes c ON os.cliente_id=c.id ORDER BY os.criado_em DESC LIMIT 10`),
      pool.query(`SELECT os.numero, os.id, c.nome as cliente_nome, os.aparelho_marca, os.aparelho_modelo, os.data_previsao
        FROM ordens_servico os LEFT JOIN clientes c ON os.cliente_id=c.id
        WHERE os.status NOT IN ('entregue','cancelada') AND os.data_previsao < CURRENT_DATE
        ORDER BY os.data_previsao LIMIT 5`),
      pool.query(`SELECT os.numero, os.id, c.nome as cliente_nome, os.aparelho_marca, os.aparelho_modelo, c.telefone
        FROM ordens_servico os LEFT JOIN clientes c ON os.cliente_id=c.id
        WHERE os.status='pronto' ORDER BY os.criado_em DESC LIMIT 5`)
    ]);

    // Data for charts (each in its own try/catch so one failure doesn't break all)
    const safeQuery = async (sql) => { try { return (await pool.query(sql)).rows; } catch(e) { console.error('Chart query error:', e.message); return []; } };

    const [chartFat7d, chartStatus, chartPgto, chartTop, chartMensal] = await Promise.all([
      safeQuery(`SELECT d::date as dia, COALESCE(SUM(c.valor),0) as total
        FROM generate_series(CURRENT_DATE - INTERVAL '6 days', CURRENT_DATE, '1 day') d
        LEFT JOIN contas c ON c.tipo='receber' AND c.status='pago' AND c.data_pagamento = d::date
        GROUP BY d::date ORDER BY d::date`),
      safeQuery(`SELECT status, COUNT(*) as total FROM ordens_servico GROUP BY status`),
      safeQuery(`SELECT forma_pagamento, COUNT(*) as total, SUM(valor) as soma
        FROM os_pagamentos GROUP BY forma_pagamento ORDER BY soma DESC`),
      safeQuery(`SELECT aparelho_marca, COUNT(*) as total FROM ordens_servico
        GROUP BY aparelho_marca ORDER BY total DESC LIMIT 5`),
      safeQuery(`SELECT DATE_TRUNC('month', criado_em) as mes, COUNT(*) as total,
        COALESCE(SUM(CASE WHEN status='entregue' THEN valor_total ELSE 0 END),0) as faturado
        FROM ordens_servico WHERE criado_em >= NOW() - INTERVAL '6 months'
        GROUP BY DATE_TRUNC('month', criado_em) ORDER BY mes`)
    ]);

    // Payment stats
    const [totalRecebido, totalAReceber, osPendentes] = await Promise.all([
      safeQuery(`SELECT COALESCE(SUM(valor_pago),0) as total FROM ordens_servico WHERE status NOT IN ('cancelada')`),
      safeQuery(`SELECT COALESCE(SUM(valor_total - valor_pago),0) as total FROM ordens_servico WHERE status NOT IN ('cancelada','entregue') AND valor_total > valor_pago`),
      safeQuery(`SELECT os.id, os.numero, c.nome as cliente_nome, os.aparelho_marca, os.aparelho_modelo,
        os.valor_total, os.valor_pago, (os.valor_total - os.valor_pago) as restante
        FROM ordens_servico os LEFT JOIN clientes c ON os.cliente_id=c.id
        WHERE os.status NOT IN ('cancelada') AND os.valor_total > os.valor_pago AND os.valor_total > 0
        ORDER BY (os.valor_total - os.valor_pago) DESC LIMIT 8`)
    ]);

    res.render('dashboard/index', {
      stats: {
        osAbertas: osAbertas.rows[0].total,
        osHoje: osHoje.rows[0].total,
        faturamentoHoje: faturamentoHoje.rows[0].total,
        estoqueBaixo: estoqueBaixo.rows[0].total,
        totalClientes: totalClientes.rows[0].total,
        faturamentoMes: faturamentoMesRes.rows[0].total,
        osEntregues: osEntreguesRes.rows[0].total,
        ticketMedio: ticketMedioRes.rows[0].media,
        totalRecebido: totalRecebido.length ? totalRecebido[0].total : 0,
        totalAReceber: totalAReceber.length ? totalAReceber[0].total : 0
      },
      ultimasOS: ultimasOS.rows,
      osAtrasadas: osAtrasadas.rows,
      osProntas: osProntas.rows,
      osPendentes: osPendentes,
      charts: {
        faturamento7d: chartFat7d,
        osPorStatus: chartStatus,
        formasPgto: chartPgto,
        topServicos: chartTop,
        osMensal: chartMensal
      }
    });
  } catch (err) {
    console.error(err);
    res.render('dashboard/index', { stats: {}, ultimasOS: [], osAtrasadas: [], osProntas: [], charts: {} });
  }
});

module.exports = router;
