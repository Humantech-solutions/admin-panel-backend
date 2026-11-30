const requireEditAccess = (req, res, next) => {
  const role = req.user?.role;
  if (['superadmin', 'super_user', 'company_admin', 'super_editor', 'company_editor'].includes(role)) {
    return next();
  }
  return res.status(403).json({ success: false, message: 'You do not have permission to perform this action.' });
};

const requireAdminAccess = (req, res, next) => {
  const role = req.user?.role;
  if (['superadmin', 'super_user', 'company_admin'].includes(role)) {
    return next();
  }
  return res.status(403).json({ success: false, message: 'Admin access required.' });
};

const requireSuperAdminOrSuperUser = (req, res, next) => {
  const role = req.user?.role;
  if (['superadmin', 'super_user'].includes(role)) {
    return next();
  }
  return res.status(403).json({
    success: false,
    message: 'Access denied: Only Super Admin and Super User can modify lead notification recipients.'
  });
};

module.exports = { requireEditAccess, requireAdminAccess, requireSuperAdminOrSuperUser };
