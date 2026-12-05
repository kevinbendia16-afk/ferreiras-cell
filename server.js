require('dotenv').config();
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const pool = require('./db');

const app = express();

app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Muitas tentativas de login. Tente novamente em 15 minutos.',
  standardHeaders: true,
  legacyHeaders: false
});

const generalLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false
});

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(generalLimiter);
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  store: new PgSession({ pool, tableName: 'session' }),
  secret: process.env.SESSION_SECRET || 'ferreiras-cell-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 }
}));

app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  next();
});

app.get('/health', (req, res) => res.status(200).send('OK'));

// PDF público para cliente acessar via WhatsApp
app.get('/os/:id/pdf', async (req, res) => {
  try {
    const ordens = require('./routes/ordens');
    // Redireciona internamente para a rota de PDF existente
    const PDFDocument = require('pdfkit');
    const { rows: [os] } = await pool.query(`SELECT os.*, c.nome as cliente_nome, c.telefone as cliente_telefone, c.email as cliente_email, c.cpf as cliente_cpf, c.endereco as cliente_endereco, u.nome as tecnico_nome
      FROM ordens_servico os LEFT JOIN clientes c ON os.cliente_id=c.id LEFT JOIN usuarios u ON os.tecnico_id=u.id WHERE os.id=$1`, [req.params.id]);
    if (!os) return res.status(404).send('OS não encontrada');
    const { rows: pecas } = await pool.query(`SELECT op.*, p.nome as produto_nome FROM os_pecas op JOIN produtos p ON op.produto_id=p.id WHERE op.ordem_id=$1`, [req.params.id]);
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=OS_${os.numero}.pdf`);
    doc.pipe(res);
    const green = '#00e676', dark = '#1a1a2e';
    doc.rect(0,0,595,80).fill(dark);
    doc.fontSize(22).fill('#ffffff').text("Ferreira's Cell",40,20);
    doc.fontSize(10).fill('#aaaaaa').text('Assistência Técnica em Celulares',40,48);
    doc.fontSize(14).fill(green).text(os.numero,400,25,{align:'right',width:155});
    const sl={aberta:'Aberta',aguardando_peca:'Ag. Peça',em_reparo:'Em Reparo',pronto:'Pronto',entregue:'Entregue',cancelada:'Cancelada'};
    doc.fontSize(10).fill('#ffffff').text(sl[os.status]||os.status,400,50,{align:'right',width:155});
    let y=100;
    doc.rect(40,y,515,20).fill('#f0f0f0'); doc.fontSize(11).fill(dark).text('DADOS DO CLIENTE',50,y+5); y+=28;
    doc.fontSize(10).fill('#333');
    doc.text(`Nome: ${os.cliente_nome||'-'}`,50,y); if(os.cliente_telefone) doc.text(`Telefone: ${os.cliente_telefone}`,300,y); y+=16;
    if(os.cliente_cpf){doc.text(`CPF: ${os.cliente_cpf}`,50,y);y+=16;}
    y+=10;
    doc.rect(40,y,515,20).fill('#f0f0f0'); doc.fontSize(11).fill(dark).text('APARELHO',50,y+5); y+=28;
    doc.fontSize(10).fill('#333');
    doc.text(`Marca/Modelo: ${os.aparelho_marca} ${os.aparelho_modelo}`,50,y); y+=16;
    doc.text(`Defeito: ${os.defeito_relatado||'-'}`,50,y,{width:500}); y+=doc.heightOfString(os.defeito_relatado||'-',{width:500})+4;
    if(os.diagnostico){doc.text(`Diagnóstico: ${os.diagnostico}`,50,y,{width:500});y+=doc.heightOfString(os.diagnostico,{width:500})+4;}
    if(os.tecnico_nome){doc.text(`Técnico: ${os.tecnico_nome}`,50,y);y+=16;}
    y+=10;
    const fmtDate=(d)=>d?new Date(d).toLocaleDateString('pt-BR'):'-';
    doc.rect(40,y,515,20).fill('#f0f0f0'); doc.fontSize(11).fill(dark).text('DATAS',50,y+5); y+=28;
    doc.fontSize(10).fill('#333');
    doc.text(`Entrada: ${fmtDate(os.criado_em)}`,50,y); doc.text(`Previsão: ${fmtDate(os.data_previsao)}`,200,y); y+=16;
    y+=10;
    if(pecas.length){
      doc.rect(40,y,515,20).fill('#f0f0f0'); doc.fontSize(11).fill(dark).text('PEÇAS / PRODUTOS',50,y+5); y+=25;
      doc.fontSize(9).fill('#666'); doc.text('Item',50,y); doc.text('Qtd',300,y); doc.text('Unit.',350,y); doc.text('Subtotal',440,y,{align:'right',width:100}); y+=14;
      doc.moveTo(50,y).lineTo(540,y).stroke('#ccc'); y+=4;
      doc.fill('#333');
      pecas.forEach(p=>{doc.text(p.produto_nome,50,y,{width:240});doc.text(String(p.quantidade),300,y);doc.text(`R$ ${Number(p.preco_unitario).toFixed(2)}`,350,y);doc.text(`R$ ${Number(p.subtotal).toFixed(2)}`,440,y,{align:'right',width:100});y+=16;});
      y+=6;
    }
    doc.rect(40,y,515,20).fill(dark); doc.fontSize(11).fill('#fff').text('VALORES',50,y+5); y+=28;
    doc.fontSize(11).fill('#333');
    const sv=Number(os.valor_servico||0),pv=Number(os.valor_pecas||0),tv=Number(os.valor_total||0),si=Number(os.valor_sinal||0),re=tv-si;
    doc.text('Mão de Obra:',50,y); doc.text(`R$ ${sv.toFixed(2)}`,440,y,{align:'right',width:100}); y+=18;
    doc.text('Peças:',50,y); doc.text(`R$ ${pv.toFixed(2)}`,440,y,{align:'right',width:100}); y+=18;
    doc.moveTo(50,y).lineTo(540,y).stroke('#ccc'); y+=6;
    doc.fontSize(13).font('Helvetica-Bold').fill(dark);
    doc.text('TOTAL:',50,y); doc.text(`R$ ${tv.toFixed(2)}`,440,y,{align:'right',width:100}); y+=20;
    doc.fontSize(10).font('Helvetica').fill('#333');
    if(si>0){doc.text(`Sinal pago: R$ ${si.toFixed(2)}`,50,y);y+=16;doc.fontSize(12).font('Helvetica-Bold').fill(green);doc.text(`Restante: R$ ${re.toFixed(2)}`,50,y);y+=20;doc.font('Helvetica');}
    if(os.forma_pagamento){doc.fontSize(10).fill('#333').text(`Forma de pagamento: ${os.forma_pagamento}`,50,y);y+=16;}
    y+=10;
    if(os.observacoes){doc.rect(40,y,515,20).fill('#f0f0f0');doc.fontSize(11).fill(dark).text('OBSERVAÇÕES',50,y+5);y+=28;doc.fontSize(10).fill('#333').text(os.observacoes,50,y,{width:500});}
    doc.moveTo(40,780).lineTo(555,780).stroke('#ccc');
    doc.fontSize(8).fill('#999').text("Ferreira's Cell - Assistência Técnica",40,788);
    doc.text(`Gerado em ${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR')}`,300,788,{align:'right',width:255});
    doc.end();
  } catch(err) { console.error(err); res.status(500).send('Erro ao gerar PDF'); }
});

const authMiddleware = require('./middlewares/auth');
const { adminOnly, adminOrTecnico } = require('./middlewares/auth');

// Backup do banco - só admin
app.get('/backup', authMiddleware, adminOnly, async (req, res) => {
  try {
    const tables = ['usuarios','clientes','produtos','ordens_servico','os_pecas','vendas','venda_itens','contas','compras','compra_itens','custos_fixos','caixa','movimentacoes_caixa','agendamentos'];
    const backup = {};
    for (const t of tables) {
      try { const { rows } = await pool.query(`SELECT * FROM ${t}`); backup[t] = rows; } catch(e) { backup[t] = []; }
    }
    backup._meta = { gerado_em: new Date().toISOString(), versao: '1.0' };
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename=backup_ferreiras_${new Date().toISOString().slice(0,10)}.json`);
    res.send(JSON.stringify(backup, null, 2));
  } catch(err) { console.error(err); res.status(500).send('Erro ao gerar backup'); }
});

app.use('/', require('./routes/auth'));
app.use('/dashboard', authMiddleware, require('./routes/dashboard'));
app.use('/clientes', authMiddleware, require('./routes/clientes'));
app.use('/ordens', authMiddleware, adminOrTecnico, require('./routes/ordens'));
app.use('/estoque', authMiddleware, adminOrTecnico, require('./routes/estoque'));
app.use('/caixa', authMiddleware, adminOnly, require('./routes/caixa'));
app.use('/financeiro', authMiddleware, adminOnly, require('./routes/financeiro'));
app.use('/pdv', authMiddleware, require('./routes/pdv'));
app.use('/vendas', authMiddleware, require('./routes/vendas'));
app.use('/configuracoes', authMiddleware, adminOnly, require('./routes/configuracoes'));
app.use('/precos', authMiddleware, adminOnly, require('./routes/precos'));
app.use('/agenda', authMiddleware, require('./routes/agenda'));
app.use('/relatorios', authMiddleware, require('./routes/relatorios'));

const PORT = process.env.PORT || 5000;

(async () => {
  try {
    await pool.query(`ALTER TABLE ordens_servico ADD COLUMN IF NOT EXISTS valor_pago NUMERIC(10,2) DEFAULT 0`);
    await pool.query(`UPDATE ordens_servico SET valor_pago = GREATEST(valor_pago, COALESCE(valor_sinal, 0)) WHERE valor_pago < COALESCE(valor_sinal, 0)`);
  } catch (e) { console.error('Migration valor_pago:', e.message); }
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS os_pagamentos (
        id SERIAL PRIMARY KEY,
        ordem_id INT REFERENCES ordens_servico(id) ON DELETE CASCADE,
        valor NUMERIC(10,2) NOT NULL,
        forma_pagamento VARCHAR(30) NOT NULL,
        tipo VARCHAR(20) DEFAULT 'pagamento',
        observacoes TEXT,
        criado_em TIMESTAMP DEFAULT NOW()
      )
    `);
  } catch (e) { console.error('Migration os_pagamentos:', e.message); }
  try {
    await pool.query(`ALTER TABLE os_pecas ADD COLUMN IF NOT EXISTS brinde BOOLEAN DEFAULT false`);
  } catch (e) { console.error('Migration brinde:', e.message); }

  app.listen(PORT, () => console.log(`Ferreira's Cell rodando na porta ${PORT}`));
})();
