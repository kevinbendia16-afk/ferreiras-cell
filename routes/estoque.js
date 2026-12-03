const router = require('express').Router();
const pool = require('../db');

router.get('/', async (req, res) => {
  const categoria = req.query.categoria || '';
  const busca = req.query.busca || '';
  let query = `SELECT p.*, cp.nome as categoria_nome, cp.tipo as categoria_tipo FROM produtos p
    LEFT JOIN categorias_produto cp ON p.categoria_id=cp.id WHERE 1=1`;
  const params = [];
  let idx = 1;
  if (categoria) { query += ` AND p.categoria_id=$${idx++}`; params.push(categoria); }
  if (busca) { query += ` AND p.nome ILIKE $${idx++}`; params.push(`%${busca}%`); }
  query += ' ORDER BY cp.nome, p.nome';
  const { rows: produtos } = await pool.query(query, params);
  const { rows: categorias } = await pool.query('SELECT * FROM categorias_produto ORDER BY tipo, nome');
  res.render('estoque/index', { produtos, categorias, categoria, busca });
});

router.get('/reposicao', async (req, res) => {
  const { rows: produtos } = await pool.query(`SELECT p.*, cp.nome as categoria_nome FROM produtos p
    LEFT JOIN categorias_produto cp ON p.categoria_id=cp.id
    WHERE p.estoque_atual < p.estoque_minimo ORDER BY (p.estoque_minimo - p.estoque_atual) DESC, cp.nome, p.nome`);
  res.render('estoque/reposicao', { produtos });
});

router.get('/reposicao/pdf', async (req, res) => {
  const PDFDocument = require('pdfkit');
  const { rows: produtos } = await pool.query(`SELECT p.*, cp.nome as categoria_nome FROM produtos p
    LEFT JOIN categorias_produto cp ON p.categoria_id=cp.id
    WHERE p.estoque_atual < p.estoque_minimo ORDER BY cp.nome, p.nome`);

  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename=reposicao_estoque_${new Date().toISOString().slice(0,10)}.pdf`);
  doc.pipe(res);

  const dark = '#1a1a2e', green = '#00e676';
  doc.rect(0,0,595,70).fill(dark);
  doc.fontSize(20).fill('#ffffff').text("Ferreira's Cell",40,18);
  doc.fontSize(10).fill('#aaaaaa').text('Relatório de Reposição de Estoque',40,42);
  doc.fontSize(9).fill(green).text(new Date().toLocaleDateString('pt-BR'),400,25,{align:'right',width:155});

  let y = 90;
  doc.rect(40,y,515,22).fill('#f0f0f0');
  doc.fontSize(9).fill('#333').font('Helvetica-Bold');
  doc.text('PRODUTO',50,y+6,{width:180}); doc.text('CATEGORIA',235,y+6,{width:100}); doc.text('ATUAL',340,y+6,{width:50,align:'center'}); doc.text('MÍNIMO',395,y+6,{width:50,align:'center'}); doc.text('REPOR',450,y+6,{width:50,align:'center'}); doc.text('CUSTO EST.',505,y+6,{width:50,align:'right'});
  y += 26;
  doc.font('Helvetica');

  let totalCusto = 0;
  produtos.forEach(p => {
    if (y > 760) { doc.addPage(); y = 40; }
    const repor = p.estoque_minimo - p.estoque_atual;
    const custo = repor * Number(p.preco_custo || 0);
    totalCusto += custo;
    doc.fontSize(9).fill('#333');
    doc.text(p.nome,50,y,{width:180}); doc.text(p.categoria_nome||'-',235,y,{width:100}); doc.text(String(p.estoque_atual),340,y,{width:50,align:'center'}); doc.text(String(p.estoque_minimo),395,y,{width:50,align:'center'});
    doc.fill('#d32f2f').font('Helvetica-Bold').text(String(repor),450,y,{width:50,align:'center'});
    doc.fill('#333').font('Helvetica').text(`R$ ${custo.toFixed(2)}`,490,y,{width:65,align:'right'});
    y += 18;
    doc.moveTo(50,y-2).lineTo(555,y-2).stroke('#eee');
  });

  y += 10;
  doc.rect(40,y,515,25).fill(dark);
  doc.fontSize(11).fill('#fff').font('Helvetica-Bold');
  doc.text(`${produtos.length} itens para repor`,50,y+6);
  doc.text(`Custo estimado: R$ ${totalCusto.toFixed(2)}`,300,y+6,{align:'right',width:255});

  if (!produtos.length) {
    doc.fontSize(14).fill('#333').font('Helvetica').text('Nenhum produto abaixo do estoque mínimo!',50,120,{align:'center',width:500});
  }

  doc.end();
});

router.get('/novo', async (req, res) => {
  const { rows: categorias } = await pool.query('SELECT * FROM categorias_produto ORDER BY tipo, nome');
  res.render('estoque/form', { produto: null, categorias, error: null });
});

router.post('/', async (req, res) => {
  const { nome, categoria_id, preco_custo, preco_venda, estoque_atual, estoque_minimo, codigo_barras } = req.body;
  try {
    await pool.query('INSERT INTO produtos (nome,categoria_id,preco_custo,preco_venda,estoque_atual,estoque_minimo,codigo_barras) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [nome, categoria_id, preco_custo || 0, preco_venda || 0, estoque_atual || 0, estoque_minimo || 1, codigo_barras || null]);
    res.redirect('/estoque');
  } catch (err) {
    console.error(err);
    const { rows: categorias } = await pool.query('SELECT * FROM categorias_produto ORDER BY tipo, nome');
    res.render('estoque/form', { produto: req.body, categorias, error: 'Erro ao salvar' });
  }
});

router.get('/:id/editar', async (req, res) => {
  const { rows: [produto] } = await pool.query('SELECT * FROM produtos WHERE id=$1', [req.params.id]);
  if (!produto) return res.redirect('/estoque');
  const { rows: categorias } = await pool.query('SELECT * FROM categorias_produto ORDER BY tipo, nome');
  res.render('estoque/form', { produto, categorias, error: null });
});

router.post('/:id', async (req, res) => {
  const { nome, categoria_id, preco_custo, preco_venda, estoque_atual, estoque_minimo, codigo_barras } = req.body;
  await pool.query('UPDATE produtos SET nome=$1,categoria_id=$2,preco_custo=$3,preco_venda=$4,estoque_atual=$5,estoque_minimo=$6,codigo_barras=$7 WHERE id=$8',
    [nome, categoria_id, preco_custo || 0, preco_venda || 0, estoque_atual || 0, estoque_minimo || 1, codigo_barras || null, req.params.id]);
  res.redirect('/estoque');
});

router.post('/:id/entrada', async (req, res) => {
  const qtd = Number(req.body.quantidade);
  if (qtd > 0) await pool.query('UPDATE produtos SET estoque_atual=estoque_atual+$1 WHERE id=$2', [qtd, req.params.id]);
  res.redirect('/estoque');
});

router.get('/categorias', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM categorias_produto ORDER BY tipo, nome');
  res.render('estoque/categorias', { categorias: rows });
});

router.post('/categorias', async (req, res) => {
  const { nome, tipo } = req.body;
  await pool.query('INSERT INTO categorias_produto (nome, tipo) VALUES ($1,$2)', [nome, tipo]);
  res.redirect('/estoque/categorias');
});

module.exports = router;
