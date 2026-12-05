const router = require('express').Router();
const pool = require('../db');

async function gerarNumeroOS() {
  const ano = new Date().getFullYear();
  const { rows } = await pool.query("SELECT COUNT(*) as total FROM ordens_servico WHERE numero LIKE $1", [`OS${ano}%`]);
  const seq = String(Number(rows[0].total) + 1).padStart(5, '0');
  return `OS${ano}${seq}`;
}

router.get('/', async (req, res) => {
  const status = req.query.status || '';
  const busca = req.query.busca || '';
  let query = `SELECT os.*, c.nome as cliente_nome, u.nome as tecnico_nome
    FROM ordens_servico os
    LEFT JOIN clientes c ON os.cliente_id=c.id
    LEFT JOIN usuarios u ON os.tecnico_id=u.id WHERE 1=1`;
  const params = [];
  let idx = 1;
  if (status) { query += ` AND os.status=$${idx++}`; params.push(status); }
  if (busca) { query += ` AND (c.nome ILIKE $${idx} OR os.numero ILIKE $${idx} OR os.aparelho_modelo ILIKE $${idx})`; params.push(`%${busca}%`); idx++; }
  query += ' ORDER BY os.criado_em DESC';
  const { rows } = await pool.query(query, params);
  res.render('ordens/index', { ordens: rows, status, busca });
});

router.get('/nova', async (req, res) => {
  const { rows: clientes } = await pool.query('SELECT id, nome FROM clientes ORDER BY nome');
  const { rows: tecnicos } = await pool.query("SELECT id, nome FROM usuarios WHERE ativo=true AND papel IN ('admin','tecnico') ORDER BY nome");
  res.render('ordens/form', { os: null, clientes, tecnicos, error: null });
});

router.post('/', async (req, res) => {
  const { cliente_id, tecnico_id, aparelho_marca, aparelho_modelo, imei, defeito_relatado, data_previsao, observacoes, valor_servico, valor_sinal } = req.body;
  try {
    const numero = await gerarNumeroOS();
    const servico = Number(valor_servico || 0);
    const sinal = Number(valor_sinal || 0);
    const { rows } = await pool.query(
      `INSERT INTO ordens_servico (numero,cliente_id,tecnico_id,aparelho_marca,aparelho_modelo,imei,defeito_relatado,data_previsao,observacoes,valor_servico,valor_sinal,valor_total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [numero, cliente_id, tecnico_id || null, aparelho_marca, aparelho_modelo, imei || null, defeito_relatado, data_previsao || null, observacoes || null, servico, sinal, servico]
    );
    const formaPgto = req.body.forma_pagamento || 'Pix';
    if (sinal > 0) {
      await pool.query('UPDATE ordens_servico SET valor_pago=$1 WHERE id=$2', [sinal, rows[0].id]);
      await pool.query(
        "INSERT INTO os_pagamentos (ordem_id,valor,forma_pagamento,tipo) VALUES ($1,$2,$3,'sinal')",
        [rows[0].id, sinal, formaPgto]
      );
      const { rows: [caixaAberto] } = await pool.query("SELECT id FROM caixa WHERE status='aberto' LIMIT 1");
      if (caixaAberto) {
        await pool.query(
          'INSERT INTO movimentacoes_caixa (caixa_id,tipo,categoria,descricao,valor,forma_pagamento,referencia_tipo,referencia_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [caixaAberto.id, 'entrada', 'Sinal OS', `Sinal OS ${numero}`, sinal, formaPgto, 'os', rows[0].id]
        );
      }
      await pool.query(
        "INSERT INTO contas (tipo,descricao,valor,data_vencimento,status,data_pagamento,categoria) VALUES ('receber',$1,$2,CURRENT_DATE,'pago',CURRENT_DATE,'Sinal OS')",
        [`Sinal OS ${numero}`, sinal]
      );
    }
    res.redirect(`/ordens/${rows[0].id}`);
  } catch (err) {
    console.error(err);
    const { rows: clientes } = await pool.query('SELECT id, nome FROM clientes ORDER BY nome');
    const { rows: tecnicos } = await pool.query("SELECT id, nome FROM usuarios WHERE ativo=true AND papel IN ('admin','tecnico') ORDER BY nome");
    res.render('ordens/form', { os: req.body, clientes, tecnicos, error: 'Erro ao salvar' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const { rows: [os] } = await pool.query(`SELECT os.*, c.nome as cliente_nome, c.telefone as cliente_telefone, u.nome as tecnico_nome
      FROM ordens_servico os LEFT JOIN clientes c ON os.cliente_id=c.id LEFT JOIN usuarios u ON os.tecnico_id=u.id WHERE os.id=$1`, [req.params.id]);
    if (!os) return res.redirect('/ordens');
    const { rows: allPecas } = await pool.query(`SELECT op.*, p.nome as produto_nome FROM os_pecas op JOIN produtos p ON op.produto_id=p.id WHERE op.ordem_id=$1`, [req.params.id]);
    const pecas = allPecas.filter(p => !p.brinde);
    const brindes = allPecas.filter(p => p.brinde);
    const { rows: produtos } = await pool.query("SELECT id, nome, preco_venda, estoque_atual FROM produtos WHERE estoque_atual > 0 ORDER BY nome");
    let pagamentos = [];
    try { const r = await pool.query('SELECT * FROM os_pagamentos WHERE ordem_id=$1 ORDER BY criado_em', [req.params.id]); pagamentos = r.rows; } catch(e) {}
    res.render('ordens/show', { os, pecas, brindes, produtos, pagamentos });
  } catch (err) {
    console.error('Erro ao carregar OS:', err);
    res.redirect('/ordens');
  }
});

router.get('/:id/editar', async (req, res) => {
  const { rows: [os] } = await pool.query('SELECT * FROM ordens_servico WHERE id=$1', [req.params.id]);
  if (!os) return res.redirect('/ordens');
  const { rows: clientes } = await pool.query('SELECT id, nome FROM clientes ORDER BY nome');
  const { rows: tecnicos } = await pool.query("SELECT id, nome FROM usuarios WHERE ativo=true AND papel IN ('admin','tecnico') ORDER BY nome");
  res.render('ordens/form', { os, clientes, tecnicos, error: null });
});

router.post('/:id', async (req, res) => {
  const { cliente_id, tecnico_id, aparelho_marca, aparelho_modelo, imei, defeito_relatado, diagnostico, solucao, status, valor_servico, valor_sinal, forma_pagamento, data_previsao, observacoes } = req.body;

  const { rows: [osAtual] } = await pool.query('SELECT * FROM ordens_servico WHERE id=$1', [req.params.id]);

  const updates = { cliente_id, tecnico_id: tecnico_id || null, aparelho_marca, aparelho_modelo, imei: imei || null, defeito_relatado, diagnostico: diagnostico || null, solucao: solucao || null, status, valor_servico: valor_servico || 0, valor_sinal: valor_sinal || 0, forma_pagamento: forma_pagamento || null, data_previsao: data_previsao || null, observacoes: observacoes || null };
  if (status === 'pronto' || status === 'entregue') updates.data_conclusao = new Date();
  if (status === 'entregue') updates.data_entrega = new Date();

  const { rows: pecasOS } = await pool.query('SELECT COALESCE(SUM(subtotal),0) as total FROM os_pecas WHERE ordem_id=$1', [req.params.id]);
  updates.valor_pecas = pecasOS[0].total;
  updates.valor_total = Number(updates.valor_servico) + Number(updates.valor_pecas);

  const cols = Object.keys(updates);
  const vals = Object.values(updates);
  const setClause = cols.map((c, i) => `${c}=$${i + 1}`).join(',');
  await pool.query(`UPDATE ordens_servico SET ${setClause} WHERE id=$${cols.length + 1}`, [...vals, req.params.id]);

  res.redirect(`/ordens/${req.params.id}`);
});

// Status rápido (botões na show)
router.post('/:id/status', async (req, res) => {
  const { status } = req.body;
  const valid = ['aberta','aguardando_peca','em_reparo','pronto','entregue','cancelada'];
  if (!valid.includes(status)) return res.redirect(`/ordens/${req.params.id}`);

  const { rows: [osAtual] } = await pool.query('SELECT * FROM ordens_servico WHERE id=$1', [req.params.id]);
  if (!osAtual) return res.redirect('/ordens');

  const updates = { status };
  if (status === 'pronto' || status === 'entregue') updates.data_conclusao = new Date();
  if (status === 'entregue') updates.data_entrega = new Date();

  const cols = Object.keys(updates);
  const vals = Object.values(updates);
  await pool.query(`UPDATE ordens_servico SET ${cols.map((c,i)=>`${c}=$${i+1}`).join(',')} WHERE id=$${cols.length+1}`, [...vals, req.params.id]);

  res.redirect(`/ordens/${req.params.id}`);
});

router.post('/:id/pagamento', async (req, res) => {
  try {
    const { valor, forma_pagamento, observacoes } = req.body;
    const pgtoValor = Number(valor);
    if (!pgtoValor || pgtoValor <= 0) return res.redirect(`/ordens/${req.params.id}`);

    const { rows: [os] } = await pool.query('SELECT * FROM ordens_servico WHERE id=$1', [req.params.id]);
    if (!os) return res.redirect('/ordens');

    const totalOS = Number(os.valor_total || 0);
    const pago = Number(os.valor_pago || 0);
    const restanteAtual = totalOS - pago;
    const valorPagar = Math.min(pgtoValor, restanteAtual);
    if (valorPagar <= 0) return res.redirect(`/ordens/${req.params.id}`);

    const novoPago = pago + valorPagar;
    await pool.query('UPDATE ordens_servico SET valor_pago=$1, forma_pagamento=$2 WHERE id=$3', [novoPago, forma_pagamento, req.params.id]);

    await pool.query(
      "INSERT INTO os_pagamentos (ordem_id,valor,forma_pagamento,tipo,observacoes) VALUES ($1,$2,$3,'pagamento',$4)",
      [req.params.id, valorPagar, forma_pagamento, observacoes || null]
    );

    await pool.query(
      "INSERT INTO contas (tipo,descricao,valor,data_vencimento,status,data_pagamento,categoria) VALUES ('receber',$1,$2,CURRENT_DATE,'pago',CURRENT_DATE,'Ordem de Serviço')",
      [`OS ${os.numero} - Pagamento`, valorPagar]
    );

    const { rows: [caixaAberto] } = await pool.query("SELECT id FROM caixa WHERE status='aberto' LIMIT 1");
    if (caixaAberto) {
      await pool.query(
        'INSERT INTO movimentacoes_caixa (caixa_id,tipo,categoria,descricao,valor,forma_pagamento,referencia_tipo,referencia_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [caixaAberto.id, 'entrada', 'Ordem de Serviço', `OS ${os.numero} - Pgto`, valorPagar, forma_pagamento, 'os', req.params.id]
      );
    }

    res.redirect(`/ordens/${req.params.id}`);
  } catch (err) {
    console.error('Erro ao registrar pagamento:', err);
    res.redirect(`/ordens/${req.params.id}`);
  }
});

router.post('/:id/pagamento/:pgtoId/excluir', async (req, res) => {
  try {
    const { id, pgtoId } = req.params;
    const { rows: [pgto] } = await pool.query('SELECT * FROM os_pagamentos WHERE id=$1 AND ordem_id=$2', [pgtoId, id]);
    if (!pgto) return res.redirect(`/ordens/${id}`);

    const { rows: [os] } = await pool.query('SELECT * FROM ordens_servico WHERE id=$1', [id]);
    if (!os) return res.redirect('/ordens');

    const novoPago = Math.max(0, Number(os.valor_pago || 0) - Number(pgto.valor));
    await pool.query('UPDATE ordens_servico SET valor_pago=$1 WHERE id=$2', [novoPago, id]);
    await pool.query('DELETE FROM os_pagamentos WHERE id=$1', [pgtoId]);
    await pool.query(
      "DELETE FROM contas WHERE id = (SELECT id FROM contas WHERE tipo='receber' AND descricao LIKE $1 AND valor=$2 AND status='pago' AND categoria IN ('Ordem de Serviço','Sinal OS') ORDER BY id DESC LIMIT 1)",
      [`%${os.numero}%`, Number(pgto.valor)]
    );
    await pool.query(
      "DELETE FROM movimentacoes_caixa WHERE id = (SELECT id FROM movimentacoes_caixa WHERE referencia_tipo='os' AND referencia_id=$1 AND valor=$2 AND tipo='entrada' ORDER BY id DESC LIMIT 1)",
      [id, Number(pgto.valor)]
    );

    res.redirect(`/ordens/${id}`);
  } catch (err) {
    console.error('Erro ao excluir pagamento:', err);
    res.redirect(`/ordens/${req.params.id}`);
  }
});

router.post('/:id/pecas', async (req, res) => {
  const { produto_id, quantidade } = req.body;
  const { rows: [prod] } = await pool.query('SELECT preco_venda, preco_custo, estoque_atual FROM produtos WHERE id=$1', [produto_id]);
  if (!prod || prod.estoque_atual < quantidade) {
    return res.redirect(`/ordens/${req.params.id}?error=Estoque insuficiente`);
  }
  const subtotal = prod.preco_venda * quantidade;
  const custoUnit = Number(prod.preco_custo || 0);
  await pool.query('INSERT INTO os_pecas (ordem_id,produto_id,quantidade,preco_unitario,preco_custo,subtotal) VALUES ($1,$2,$3,$4,$5,$6)',
    [req.params.id, produto_id, quantidade, prod.preco_venda, custoUnit, subtotal]);
  await pool.query('UPDATE produtos SET estoque_atual=estoque_atual-$1 WHERE id=$2', [quantidade, produto_id]);
  const { rows: pecasOS } = await pool.query('SELECT COALESCE(SUM(subtotal),0) as total_venda, COALESCE(SUM(preco_custo*quantidade),0) as total_custo FROM os_pecas WHERE ordem_id=$1', [req.params.id]);
  await pool.query('UPDATE ordens_servico SET valor_pecas=$1, custo_pecas=$2, valor_total=valor_servico+$1 WHERE id=$3', [pecasOS[0].total_venda, pecasOS[0].total_custo, req.params.id]);
  res.redirect(`/ordens/${req.params.id}`);
});

router.post('/:id/brinde', async (req, res) => {
  try {
    const { produto_id, quantidade } = req.body;
    const qtd = Number(quantidade) || 1;
    const { rows: [prod] } = await pool.query('SELECT nome, preco_custo, estoque_atual FROM produtos WHERE id=$1', [produto_id]);
    if (!prod || prod.estoque_atual < qtd) {
      return res.redirect(`/ordens/${req.params.id}?error=Estoque insuficiente`);
    }
    const custoUnit = Number(prod.preco_custo || 0);
    await pool.query('INSERT INTO os_pecas (ordem_id,produto_id,quantidade,preco_unitario,preco_custo,subtotal,brinde) VALUES ($1,$2,$3,0,$4,0,true)',
      [req.params.id, produto_id, qtd, custoUnit]);
    await pool.query('UPDATE produtos SET estoque_atual=estoque_atual-$1 WHERE id=$2', [qtd, produto_id]);
    res.redirect(`/ordens/${req.params.id}`);
  } catch (err) {
    console.error('Erro ao adicionar brinde:', err);
    res.redirect(`/ordens/${req.params.id}`);
  }
});

router.post('/:id/pecas/:pecaId/remover', async (req, res) => {
  const { rows: [peca] } = await pool.query('SELECT * FROM os_pecas WHERE id=$1', [req.params.pecaId]);
  if (peca) {
    await pool.query('UPDATE produtos SET estoque_atual=estoque_atual+$1 WHERE id=$2', [peca.quantidade, peca.produto_id]);
    await pool.query('DELETE FROM os_pecas WHERE id=$1', [req.params.pecaId]);
    const { rows: pecasOS } = await pool.query('SELECT COALESCE(SUM(subtotal),0) as total_venda, COALESCE(SUM(preco_custo*quantidade),0) as total_custo FROM os_pecas WHERE ordem_id=$1', [req.params.id]);
    await pool.query('UPDATE ordens_servico SET valor_pecas=$1, custo_pecas=$2, valor_total=valor_servico+$1 WHERE id=$3', [pecasOS[0].total_venda, pecasOS[0].total_custo, req.params.id]);
  }
  res.redirect(`/ordens/${req.params.id}`);
});

router.get('/:id/pdf', async (req, res) => {
  const PDFDocument = require('pdfkit');
  const { rows: [os] } = await pool.query(`SELECT os.*, c.nome as cliente_nome, c.telefone as cliente_telefone, c.email as cliente_email, c.cpf as cliente_cpf, c.endereco as cliente_endereco, u.nome as tecnico_nome
    FROM ordens_servico os LEFT JOIN clientes c ON os.cliente_id=c.id LEFT JOIN usuarios u ON os.tecnico_id=u.id WHERE os.id=$1`, [req.params.id]);
  if (!os) return res.redirect('/ordens');
  const { rows: pecas } = await pool.query(`SELECT op.*, p.nome as produto_nome FROM os_pecas op JOIN produtos p ON op.produto_id=p.id WHERE op.ordem_id=$1`, [req.params.id]);

  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename=OS_${os.numero}.pdf`);
  doc.pipe(res);

  const green = '#00e676';
  const dark = '#1a1a2e';

  // Header
  doc.rect(0, 0, 595, 80).fill(dark);
  doc.fontSize(22).fill('#ffffff').text("Ferreira's Cell", 40, 20);
  doc.fontSize(10).fill('#aaaaaa').text('Assistência Técnica em Celulares', 40, 48);
  doc.fontSize(14).fill(green).text(os.numero, 400, 25, { align: 'right', width: 155 });
  const statusLabel = { aberta: 'Aberta', aguardando_peca: 'Ag. Peça', em_reparo: 'Em Reparo', pronto: 'Pronto', entregue: 'Entregue', cancelada: 'Cancelada' };
  doc.fontSize(10).fill('#ffffff').text(statusLabel[os.status] || os.status, 400, 50, { align: 'right', width: 155 });

  let y = 100;

  // Cliente
  doc.rect(40, y, 515, 20).fill('#f0f0f0');
  doc.fontSize(11).fill(dark).text('DADOS DO CLIENTE', 50, y + 5);
  y += 28;
  doc.fontSize(10).fill('#333333');
  doc.text(`Nome: ${os.cliente_nome || '-'}`, 50, y);
  if (os.cliente_telefone) doc.text(`Telefone: ${os.cliente_telefone}`, 300, y);
  y += 16;
  if (os.cliente_cpf) { doc.text(`CPF: ${os.cliente_cpf}`, 50, y); y += 16; }
  if (os.cliente_email) { doc.text(`Email: ${os.cliente_email}`, 50, y); y += 16; }
  if (os.cliente_endereco) { doc.text(`Endereço: ${os.cliente_endereco}`, 50, y); y += 16; }

  y += 10;

  // Aparelho
  doc.rect(40, y, 515, 20).fill('#f0f0f0');
  doc.fontSize(11).fill(dark).text('APARELHO', 50, y + 5);
  y += 28;
  doc.fontSize(10).fill('#333333');
  doc.text(`Marca/Modelo: ${os.aparelho_marca} ${os.aparelho_modelo}`, 50, y);
  if (os.imei) doc.text(`IMEI: ${os.imei}`, 350, y);
  y += 16;
  doc.text(`Defeito: ${os.defeito_relatado || '-'}`, 50, y, { width: 500 });
  y += doc.heightOfString(os.defeito_relatado || '-', { width: 500 }) + 4;
  if (os.diagnostico) { doc.text(`Diagnóstico: ${os.diagnostico}`, 50, y, { width: 500 }); y += doc.heightOfString(os.diagnostico, { width: 500 }) + 4; }
  if (os.solucao) { doc.text(`Solução: ${os.solucao}`, 50, y, { width: 500 }); y += doc.heightOfString(os.solucao, { width: 500 }) + 4; }
  if (os.tecnico_nome) { doc.text(`Técnico: ${os.tecnico_nome}`, 50, y); y += 16; }

  y += 10;

  // Datas
  doc.rect(40, y, 515, 20).fill('#f0f0f0');
  doc.fontSize(11).fill(dark).text('DATAS', 50, y + 5);
  y += 28;
  doc.fontSize(10).fill('#333333');
  const fmtDate = (d) => d ? new Date(d).toLocaleDateString('pt-BR') : '-';
  doc.text(`Entrada: ${fmtDate(os.criado_em)}`, 50, y);
  doc.text(`Previsão: ${fmtDate(os.data_previsao)}`, 200, y);
  if (os.data_conclusao) doc.text(`Conclusão: ${fmtDate(os.data_conclusao)}`, 370, y);
  y += 16;
  if (os.data_entrega) { doc.text(`Entrega: ${fmtDate(os.data_entrega)}`, 50, y); y += 16; }

  y += 10;

  // Peças
  if (pecas.length) {
    doc.rect(40, y, 515, 20).fill('#f0f0f0');
    doc.fontSize(11).fill(dark).text('PEÇAS / PRODUTOS', 50, y + 5);
    y += 25;
    doc.fontSize(9).fill('#666666');
    doc.text('Item', 50, y); doc.text('Qtd', 300, y); doc.text('Unit.', 350, y); doc.text('Subtotal', 440, y, { align: 'right', width: 100 });
    y += 14;
    doc.moveTo(50, y).lineTo(540, y).stroke('#cccccc');
    y += 4;
    doc.fill('#333333');
    pecas.forEach(p => {
      doc.text(p.produto_nome, 50, y, { width: 240 });
      doc.text(String(p.quantidade), 300, y);
      doc.text(`R$ ${Number(p.preco_unitario).toFixed(2)}`, 350, y);
      doc.text(`R$ ${Number(p.subtotal).toFixed(2)}`, 440, y, { align: 'right', width: 100 });
      y += 16;
    });
    y += 6;
  }

  // Valores
  doc.rect(40, y, 515, 20).fill(dark);
  doc.fontSize(11).fill('#ffffff').text('VALORES', 50, y + 5);
  y += 28;
  doc.fontSize(11).fill('#333333');
  const servico = Number(os.valor_servico || 0);
  const pecasTotal = Number(os.valor_pecas || 0);
  const total = Number(os.valor_total || 0);
  const sinal = Number(os.valor_sinal || 0);
  const restante = total - sinal;

  doc.text('Mão de Obra:', 50, y); doc.text(`R$ ${servico.toFixed(2)}`, 440, y, { align: 'right', width: 100 }); y += 18;
  doc.text('Peças:', 50, y); doc.text(`R$ ${pecasTotal.toFixed(2)}`, 440, y, { align: 'right', width: 100 }); y += 18;
  doc.moveTo(50, y).lineTo(540, y).stroke('#cccccc'); y += 6;
  doc.fontSize(13).font('Helvetica-Bold').fill(dark);
  doc.text('TOTAL:', 50, y); doc.text(`R$ ${total.toFixed(2)}`, 440, y, { align: 'right', width: 100 }); y += 20;
  doc.fontSize(10).font('Helvetica').fill('#333333');
  if (sinal > 0) {
    doc.text(`Sinal pago: R$ ${sinal.toFixed(2)}`, 50, y); y += 16;
    doc.fontSize(12).font('Helvetica-Bold').fill(green);
    doc.text(`Restante: R$ ${restante.toFixed(2)}`, 50, y); y += 20;
    doc.font('Helvetica');
  }
  if (os.forma_pagamento) { doc.fontSize(10).fill('#333333').text(`Forma de pagamento: ${os.forma_pagamento}`, 50, y); y += 16; }

  y += 10;
  if (os.observacoes) {
    doc.rect(40, y, 515, 20).fill('#f0f0f0');
    doc.fontSize(11).fill(dark).text('OBSERVAÇÕES', 50, y + 5);
    y += 28;
    doc.fontSize(10).fill('#333333').text(os.observacoes, 50, y, { width: 500 });
    y += doc.heightOfString(os.observacoes, { width: 500 }) + 10;
  }

  // Footer
  const footerY = 780;
  doc.moveTo(40, footerY).lineTo(555, footerY).stroke('#cccccc');
  doc.fontSize(8).fill('#999999').text("Ferreira's Cell - Assistência Técnica", 40, footerY + 8);
  doc.text(`Documento gerado em ${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR')}`, 300, footerY + 8, { align: 'right', width: 255 });

  doc.end();
});

module.exports = router;
