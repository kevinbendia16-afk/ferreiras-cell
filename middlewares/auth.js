const authMiddleware = (req, res, next) => {
  if (!req.session.user) return res.redirect('/login');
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
