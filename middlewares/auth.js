const INACTIVITY_TIMEOUT = 15 * 60 * 1000; // 15 minutos

const authMiddleware = (req, res, next) => {
  if (!req.session.user) return res.redirect('/login');

  const now = Date.now();
  if (req.session.lastActivity && (now - req.session.lastActivity > INACTIVITY_TIMEOUT)) {
    req.session.destroy();
    return res.redirect('/login?msg=sessao_expirada');
  }
  req.session.lastActivity = now;
  next();
};

const adminOnly = (req, res, next) => {
  if (!req.session.user) return res.redirect('/login');
  if (req.session.user.papel !== 'admin') return res.redirect('/dashboard');
  next();
};

const adminOrTecnico = (req, res, next) => {
  if (!req.session.user) return res.redirect('/login');
  if (!['admin', 'tecnico'].includes(req.session.user.papel)) return res.redirect('/dashboard');
  next();
};

module.exports = authMiddleware;
module.exports.adminOnly = adminOnly;
module.exports.adminOrTecnico = adminOrTecnico;
