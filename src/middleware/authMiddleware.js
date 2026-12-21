const jwt = require('jsonwebtoken');
const User = require('../models/userModel');

const SECRET = process.env.JWT_SECRET || "mysecretkey";

module.exports = async (req, res, next) => {
  let token = req.headers.authorization;

  if (!token) {
    return res.status(401).json({ success: false, message: "No token provided" });
  }

  // Handle "Bearer <token>" format
  if (token.startsWith('Bearer ')) {
    token = token.slice(7, token.length);
  }

  try {
    const decoded = jwt.verify(token, SECRET);
    const dbUser = await User.findById(decoded.id)
      .select('status role companyId email name')
      .lean();

    if (!dbUser) {
      return res.status(401).json({ success: false, message: "User account not found" });
    }

    if (dbUser.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    req.user = {
      ...decoded,
      id: String(dbUser._id),
      role: dbUser.role,
      companyId: dbUser.companyId ? String(dbUser.companyId) : null,
      email: dbUser.email,
      name: dbUser.name,
      status: dbUser.status
    };
    next();
  } catch (err) {
    res.status(401).json({ success: false, message: "Invalid or expired token" });
  }
};