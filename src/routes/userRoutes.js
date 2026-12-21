const express = require('express');
const router = express.Router();

const authMiddleware = require('../middleware/authMiddleware');
const User = require('../models/userModel');
const Company = require('../models/companyModel');
const userController = require('../controllers/userController');

router.get('/profile', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password -mfaSecret -setupToken -emailOtp').lean();
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    let companySlug = null;
    let companyName = null;
    if (user.companyId) {
      const comp = await Company.findById(user.companyId).select('slug name').lean();
      if (comp) {
        companySlug = comp.slug;
        companyName = comp.name;
      }
    }
    res.json({
      success: true,
      message: "Protected route ✅",
      user: {
        ...user,
        companySlug,
        companyName
      }
    });
  } catch (error) {
    console.error("Profile fetch error:", error);
    res.status(500).json({ success: false, message: "Server error fetching profile details" });
  }
});

router.put('/profile', authMiddleware, async (req, res) => {
  try {
    const { name, phone, department } = req.body;
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    if (name && typeof name === 'string' && name.trim()) {
      user.name = name.trim();
    }
    if (phone !== undefined) {
      user.phone = String(phone).trim();
    }
    if (department !== undefined) {
      user.department = String(department).trim();
    }
    await user.save();

    const safeUser = user.toObject();
    delete safeUser.password;
    delete safeUser.mfaSecret;
    delete safeUser.setupToken;
    delete safeUser.emailOtp;

    res.json({ success: true, message: "Profile updated successfully", user: safeUser });
  } catch (error) {
    console.error("Profile update error:", error);
    res.status(500).json({ success: false, message: "Server error updating profile" });
  }
});

// Collaborator & User management routes
router.get('/', authMiddleware, userController.getUsers);
router.post('/', authMiddleware, userController.createUser);
router.put('/:id', authMiddleware, userController.updateUser);
router.put('/:id/password', authMiddleware, userController.changeUserPassword);
router.post('/:id/resend-invite', authMiddleware, userController.resendInvitation);
router.delete('/:id', authMiddleware, userController.deleteUser);

module.exports = router;
